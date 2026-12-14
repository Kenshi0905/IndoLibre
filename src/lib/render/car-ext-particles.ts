/**
 * Runtime controller for car extension exhaust flames/backfires and pooled exhaust smoke,
 * engine smoke, and brake dust/spark particles (`CAR.extras.extFx`).
 *
 * Designed for zero per-frame allocations: flame jets share two procedural cone geometries
 * and a generated `DataTexture`, and particles use fixed-capacity `THREE.InstancedMesh` pools
 * backed by flat typed arrays.
 */
import * as THREE from "three";
import { MAX_EXT_POINT_LIGHTS } from "./car-ext-lights";
import type { CarTelemetry } from "@/types/f1";
import type {
  CarExtFx,
  CarExtFxFrameContext,
  ExtExhaustFlameEntry,
  ExtParticleEmitterEntry,
  RGB3,
  Vec3,
} from "./car-ext-fx-types";

const SMOKE_POOL_CAP = 40;
const SPARK_POOL_CAP = 24;

// Module-level scratch math objects (zero per-frame allocations)
const _upAxis = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _quatA = new THREE.Quaternion();
const _matA = new THREE.Matrix4();
const _colorA = new THREE.Color();
const _colorB = new THREE.Color();
const _coreBlue = new THREE.Color(0.62, 0.88, 1.0);
const _coreHot = new THREE.Color(1.0, 0.94, 0.78);
const _tailAmber = new THREE.Color(1.0, 0.34, 0.05);
const _sparkHot = new THREE.Color(1.7, 1.38, 0.65);
const _sparkCool = new THREE.Color(1.15, 0.32, 0.04);

interface FlameEmitterState {
  entry: ExtExhaustFlameEntry;
  group: THREE.Group;
  outerMesh: THREE.Mesh;
  innerMesh: THREE.Mesh;
  outerMat: THREE.MeshBasicMaterial;
  innerMat: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  sizeM: number;
  minRpm: number;
  lightIntensity: number;
  phaseOffset: number;
  burstElapsed: number;
  burstDuration: number;
  burstStrength: number;
  pendingPopDelay: number;
  pendingPopStrength: number;
  pendingPopsLeft: number;
}

interface ParticleEmitterState {
  entry: ExtParticleEmitterEntry;
  position: THREE.Vector3;
  direction: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  sizeM: number;
  corner: 0 | 1 | 2 | 3 | null;
  smokeOwed: number;
  sparkOwed: number;
}

interface ParticlePool {
  capacity: number;
  cursor: number;
  mesh: THREE.InstancedMesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial;
  posX: Float32Array;
  posY: Float32Array;
  posZ: Float32Array;
  velX: Float32Array;
  velY: Float32Array;
  velZ: Float32Array;
  age: Float32Array;
  life: Float32Array;
  size: Float32Array;
  grow: Float32Array;
  gravity: Float32Array;
  drag: Float32Array;
  colR: Float32Array;
  colG: Float32Array;
  colB: Float32Array;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function safeDirection(dir: Vec3 | undefined, fx = 0, fy = 0, fz = -1): THREE.Vector3 {
  const v = new THREE.Vector3(
    dir && Number.isFinite(dir[0]) ? dir[0] : fx,
    dir && Number.isFinite(dir[1]) ? dir[1] : fy,
    dir && Number.isFinite(dir[2]) ? dir[2] : fz,
  );
  if (v.lengthSq() < 1e-8) {
    v.set(fx, fy, fz).normalize();
  } else {
    v.normalize();
  }
  return v;
}

function toSafeColor(rgb: RGB3 | undefined, fallbackR: number, fallbackG: number, fallbackB: number, maxChannel = 2.0): THREE.Color {
  if (!rgb || !Number.isFinite(rgb[0]) || !Number.isFinite(rgb[1]) || !Number.isFinite(rgb[2])) {
    return new THREE.Color(fallbackR, fallbackG, fallbackB);
  }
  const r = Math.max(0, rgb[0]);
  const g = Math.max(0, rgb[1]);
  const b = Math.max(0, rgb[2]);
  const peak = Math.max(r, g, b);
  if (peak < 1e-4) {
    return new THREE.Color(fallbackR, fallbackG, fallbackB);
  }
  const scale = peak > maxChannel ? maxChannel / peak : 1;
  return new THREE.Color(r * scale, g * scale, b * scale);
}

/**
 * Generates a lightweight 16x32 procedural RGBA flame falloff texture without DOM canvas access:
 * soft ignition at the exhaust tip (v=0), hot jet body (v=0.15..0.5), feathered streaks to tip (v=1).
 */
function createFlameAlphaTexture(): THREE.DataTexture {
  const width = 16;
  const height = 32;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    const baseFade = v < 0.14 ? v / 0.14 : 1;
    const tipFade = Math.pow(Math.max(0, 1 - v), 1.55);
    const longitudinal = baseFade * tipFade;
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const streak = 0.8 + 0.2 * Math.sin(u * Math.PI * 6) * (0.5 + 0.5 * v);
      const alpha = Math.round(clamp01(longitudinal * streak) * 255);
      const idx = (y * width + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = alpha;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createPool(
  capacity: number,
  geometry: THREE.BufferGeometry,
  material: THREE.MeshBasicMaterial,
  name: string,
): ParticlePool {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.count = 0;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  // Initialize instance color buffer once so setColorAt never lazily allocates during frames
  _matA.makeScale(0, 0, 0);
  _colorA.setRGB(1, 1, 1);
  for (let i = 0; i < capacity; i++) {
    mesh.setMatrixAt(i, _matA);
    mesh.setColorAt(i, _colorA);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  return {
    capacity,
    cursor: 0,
    mesh,
    geometry,
    material,
    posX: new Float32Array(capacity),
    posY: new Float32Array(capacity),
    posZ: new Float32Array(capacity),
    velX: new Float32Array(capacity),
    velY: new Float32Array(capacity),
    velZ: new Float32Array(capacity),
    age: new Float32Array(capacity),
    life: new Float32Array(capacity),
    size: new Float32Array(capacity),
    grow: new Float32Array(capacity),
    gravity: new Float32Array(capacity),
    drag: new Float32Array(capacity),
    colR: new Float32Array(capacity),
    colG: new Float32Array(capacity),
    colB: new Float32Array(capacity),
  };
}

export class CarExtParticles {
  readonly found: boolean;

  /** The flames' and particle pools' group (shown by `CarExtFxController.showForWarmUp`) */
  readonly root: THREE.Group;
  private readonly chassisGroup: THREE.Group;
  private readonly opponent: boolean;

  // Exhaust flames resources
  private readonly flames: FlameEmitterState[] = [];
  private readonly flameOuterGeom: THREE.ConeGeometry | null = null;
  private readonly flameInnerGeom: THREE.ConeGeometry | null = null;
  private readonly flameTexture: THREE.DataTexture | null = null;
  private readonly flameLight: THREE.PointLight | null = null;
  private readonly flameLightPeakIntensity: number = 0;

  // Pooled particle emitters & InstancedMesh pools
  private readonly emitters: ParticleEmitterState[] = [];
  private readonly hasExplicitBrakeSparks: boolean = false;
  private readonly smokePool: ParticlePool | null = null;
  private readonly sparkPool: ParticlePool | null = null;

  // Telemetry trigger state
  private hasPrev = false;
  private prevThrottle = 0;
  private prevGear = 0;
  private prevRpm = 0;
  private overrunCooldown = 0;
  private lastRunId: number | undefined = undefined;
  private rngState = 0x51a7f3c9;

  constructor(
    chassisGroup: THREE.Group,
    extFx: CarExtFx,
    opts?: { opponent?: boolean },
  ) {
    this.chassisGroup = chassisGroup;
    this.opponent = Boolean(opts?.opponent);
    this.root = new THREE.Group();
    this.root.name = "CAR_EXT_PARTICLES";

    // 1. Build exhaust flame emitters
    const flameDefs = extFx.exhaustFlames ?? [];
    if (flameDefs.length > 0) {
      this.flameTexture = createFlameAlphaTexture();

      // Open-base cones translated so base sits at local origin (exhaust tip) and apex points along +Y
      this.flameOuterGeom = new THREE.ConeGeometry(0.42, 1.0, 10, 1, true);
      this.flameOuterGeom.translate(0, 0.5, 0);

      this.flameInnerGeom = new THREE.ConeGeometry(0.23, 0.56, 8, 1, true);
      this.flameInnerGeom.translate(0, 0.28, 0);

      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let dirX = 0;
      let dirY = 0;
      let dirZ = 0;
      let maxLight = 0;

      for (let i = 0; i < flameDefs.length; i++) {
        const entry = flameDefs[i];
        const group = new THREE.Group();
        group.name = `EXT_EXHAUST_FLAME_${i}`;
        const px = Number.isFinite(entry.position[0]) ? entry.position[0] : 0;
        const py = Number.isFinite(entry.position[1]) ? entry.position[1] : 0.35;
        const pz = Number.isFinite(entry.position[2]) ? entry.position[2] : -2.0;
        group.position.set(px, py, pz);

        const dir = safeDirection(entry.direction, 0, 0, -1);
        group.quaternion.setFromUnitVectors(_upAxis, dir);
        group.visible = false;

        const baseColor = toSafeColor(entry.color, 1.0, 0.48, 0.14, 1.8);

        const outerMat = new THREE.MeshBasicMaterial({
          color: baseColor.clone(),
          alphaMap: this.flameTexture,
          blending: THREE.AdditiveBlending,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        });
        const innerMat = new THREE.MeshBasicMaterial({
          color: _coreBlue.clone(),
          alphaMap: this.flameTexture,
          blending: THREE.AdditiveBlending,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        });

        const outerMesh = new THREE.Mesh(this.flameOuterGeom, outerMat);
        outerMesh.frustumCulled = false;
        outerMesh.castShadow = false;
        outerMesh.receiveShadow = false;

        const innerMesh = new THREE.Mesh(this.flameInnerGeom, innerMat);
        innerMesh.frustumCulled = false;
        innerMesh.castShadow = false;
        innerMesh.receiveShadow = false;

        group.add(outerMesh);
        group.add(innerMesh);
        this.root.add(group);

        const sizeM = Math.max(0.05, Number.isFinite(entry.sizeM) ? entry.sizeM : 0.18);
        const minRpm = Math.max(1200, Number.isFinite(entry.minRpm) ? entry.minRpm! : 4200);
        const lightInt = Number.isFinite(entry.lightIntensity) ? Math.max(0, entry.lightIntensity!) : 2.2;

        sumX += px;
        sumY += py;
        sumZ += pz;
        dirX += dir.x;
        dirY += dir.y;
        dirZ += dir.z;
        if (lightInt > maxLight) maxLight = lightInt;

        this.flames.push({
          entry,
          group,
          outerMesh,
          innerMesh,
          outerMat,
          innerMat,
          baseColor,
          sizeM,
          minRpm,
          lightIntensity: lightInt,
          phaseOffset: i * 2.13,
          burstElapsed: 0,
          burstDuration: 0,
          burstStrength: 0,
          pendingPopDelay: 0,
          pendingPopStrength: 0,
          pendingPopsLeft: 0,
        });
      }

      // Single shared dynamic PointLight for player car exhaust flash bounce (off while MAX_EXT_POINT_LIGHTS is 0: a
      // light shown only during a backfire builds every lit program again, see car-ext-lights.ts)
      if (!this.opponent && maxLight > 0.01 && MAX_EXT_POINT_LIGHTS > 0) {
        const count = flameDefs.length;
        const avgDir = _vecA.set(dirX, dirY, dirZ);
        if (avgDir.lengthSq() > 1e-6) avgDir.normalize();
        else avgDir.set(0, 0, -1);

        const light = new THREE.PointLight(0xff7722, 0, 4.0, 2.0);
        light.name = "EXT_EXHAUST_FLAME_LIGHT";
        light.position.set(
          sumX / count + avgDir.x * 0.25,
          sumY / count + avgDir.y * 0.25 + 0.08,
          sumZ / count + avgDir.z * 0.25,
        );
        // Keep PointLight permanently visible (intensity 0 when off) to avoid shader recompile hitches
        light.visible = true;
        this.root.add(light);
        this.flameLight = light;
        this.flameLightPeakIntensity = Math.min(8, maxLight);
      }
    }

    // 2. Build pooled smoke / brake dust / brake sparks emitters (disabled on opponent cars to preserve budget)
    const particleDefs = this.opponent ? [] : (extFx.particles ?? []);
    if (particleDefs.length > 0) {
      let needSmoke = false;
      let needSparks = false;
      let explicitSparks = false;

      for (let i = 0; i < particleDefs.length; i++) {
        const entry = particleDefs[i];
        if (entry.kind === "brake_sparks") {
          explicitSparks = true;
          needSparks = true;
        } else if (entry.kind === "brake_dust") {
          needSmoke = true;
          // Also allow hot brake discs to spark from dust corners if no separate spark emitters exist
          needSparks = true;
        } else {
          needSmoke = true;
        }

        const defaultCol: RGB3 =
          entry.kind === "brake_dust"
            ? [0.22, 0.21, 0.2]
            : entry.kind === "brake_sparks"
              ? [1.0, 0.65, 0.18]
              : entry.kind === "engine_smoke"
                ? [0.76, 0.78, 0.82]
                : [0.68, 0.7, 0.74];

        const pos = new THREE.Vector3(
          Number.isFinite(entry.position[0]) ? entry.position[0] : 0,
          Number.isFinite(entry.position[1]) ? entry.position[1] : 0.35,
          Number.isFinite(entry.position[2]) ? entry.position[2] : -2.0,
        );
        const dir = safeDirection(entry.direction, 0, 0.15, -1);

        this.emitters.push({
          entry,
          position: pos,
          direction: dir,
          color: toSafeColor(entry.color, defaultCol[0], defaultCol[1], defaultCol[2], 1.5),
          intensity: Math.max(0.05, Number.isFinite(entry.intensity) ? entry.intensity! : 1.0),
          sizeM: Math.max(0.03, Number.isFinite(entry.sizeM) ? entry.sizeM! : 0.14),
          corner: entry.corner !== undefined ? entry.corner : null,
          smokeOwed: 0,
          sparkOwed: 0,
        });
      }

      this.hasExplicitBrakeSparks = explicitSparks;

      if (needSmoke) {
        const geom = new THREE.IcosahedronGeometry(0.5, 1);
        const mat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
        });
        this.smokePool = createPool(SMOKE_POOL_CAP, geom, mat, "EXT_PARTICLE_SMOKE_POOL");
        this.root.add(this.smokePool.mesh);
      }

      if (needSparks) {
        const geom = new THREE.BoxGeometry(0.016, 0.016, 0.15);
        const mat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          blending: THREE.AdditiveBlending,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
          toneMapped: false,
        });
        this.sparkPool = createPool(SPARK_POOL_CAP, geom, mat, "EXT_PARTICLE_SPARK_POOL");
        this.root.add(this.sparkPool.mesh);
      }
    }

    this.found = this.flames.length > 0 || this.emitters.length > 0;
    if (this.found) {
      this.chassisGroup.add(this.root);
    }
  }

  /** Fast allocation-free pseudo-random float in [0, 1) */
  private nextRand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return (x >>> 0) / 4294967296;
  }

  private clearActiveState(): void {
    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i];
      f.burstElapsed = 0;
      f.burstDuration = 0;
      f.burstStrength = 0;
      f.pendingPopDelay = 0;
      f.pendingPopsLeft = 0;
      f.group.visible = false;
    }
    if (this.flameLight) {
      this.flameLight.intensity = 0;
    }
    if (this.smokePool) {
      this.smokePool.life.fill(0);
      this.smokePool.mesh.count = 0;
      this.smokePool.mesh.visible = false;
    }
    if (this.sparkPool) {
      this.sparkPool.life.fill(0);
      this.sparkPool.mesh.count = 0;
      this.sparkPool.mesh.visible = false;
    }
    for (let i = 0; i < this.emitters.length; i++) {
      this.emitters[i].smokeOwed = 0;
      this.emitters[i].sparkOwed = 0;
    }
    this.hasPrev = false;
    this.overrunCooldown = 0;
  }

  private triggerFlameBurst(strength: number, durationMinS: number, durationMaxS: number, extraPops: number): void {
    const span = Math.max(0.01, durationMaxS - durationMinS);
    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i];
      const jitter = 0.85 + this.nextRand() * 0.3;
      f.burstElapsed = 0;
      f.burstDuration = THREE.MathUtils.clamp(durationMinS + this.nextRand() * span, 0.08, 0.24);
      f.burstStrength = THREE.MathUtils.clamp(strength * jitter, 0.25, 1.4);
      if (extraPops > 0) {
        f.pendingPopsLeft = extraPops;
        f.pendingPopDelay = 0.08 + this.nextRand() * 0.07;
        f.pendingPopStrength = f.burstStrength * (0.6 + this.nextRand() * 0.25);
      }
    }
  }

  private updateFlames(telemetry: CarTelemetry, dtS: number, nowS: number): void {
    if (this.flames.length === 0) return;

    const rpm = Math.max(0, telemetry.rpm || 0);
    const throttle = clamp01(telemetry.throttle || 0);
    const gear = telemetry.gear | 0;
    const engineActive = rpm > 500 && !telemetry.engineStalled && !telemetry.iceOff;

    // Reference minimum RPM across emitters
    let minRpm = this.flames[0].minRpm;
    for (let i = 1; i < this.flames.length; i++) {
      if (this.flames[i].minRpm < minRpm) minRpm = this.flames[i].minRpm;
    }

    if (this.overrunCooldown > 0) {
      this.overrunCooldown = Math.max(0, this.overrunCooldown - dtS);
    }

    if (engineActive && this.hasPrev) {
      // 1. High-RPM throttle lift-off backfire
      if (this.prevThrottle > 0.65 && throttle < 0.25 && rpm > minRpm) {
        const rpmBoost = clamp01((rpm - minRpm) / 3500);
        this.triggerFlameBurst(0.85 + rpmBoost * 0.45, 0.12, 0.23, rpm > minRpm * 1.15 ? 2 : 1);
        this.overrunCooldown = 0.22;
      }
      // 2. Gear downshift or upshift cut
      else if (gear !== this.prevGear && gear > 0 && this.prevGear > 0 && rpm > minRpm * 0.85) {
        const isDownshift = gear < this.prevGear;
        this.triggerFlameBurst(
          isDownshift ? 0.95 : 1.1,
          isDownshift ? 0.09 : 0.08,
          isDownshift ? 0.19 : 0.16,
          isDownshift ? 1 : 0,
        );
        this.overrunCooldown = 0.16;
      }
      // 3. Rev-limiter cut or high-RPM overrun pops
      else if (this.overrunCooldown <= 0) {
        const revLimiterCut =
          rpm > minRpm * 1.3 && throttle > 0.85 && this.prevRpm - rpm > 90;
        const highRpmOverrun =
          throttle < 0.15 && rpm > minRpm * 1.1 && (telemetry.speedKmh || 0) > 35;

        if (revLimiterCut) {
          this.triggerFlameBurst(1.05, 0.08, 0.14, 0);
          this.overrunCooldown = 0.09 + this.nextRand() * 0.06;
        } else if (highRpmOverrun && this.nextRand() < dtS * 4.5) {
          this.triggerFlameBurst(0.65 + this.nextRand() * 0.35, 0.08, 0.17, 0);
          this.overrunCooldown = 0.18 + this.nextRand() * 0.28;
        }
      }
    }

    // Advance active bursts and update visual cones
    let peakLightFactor = 0;
    let avgCoreMix = 0;
    let activeFlames = 0;

    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i];

      if (!engineActive) {
        f.burstDuration = 0;
        f.pendingPopsLeft = 0;
        f.group.visible = false;
        continue;
      }

      if (f.burstDuration > 0) {
        f.burstElapsed += dtS;
        if (f.burstElapsed >= f.burstDuration) {
          f.burstDuration = 0;
          f.burstElapsed = 0;
        }
      } else if (f.pendingPopsLeft > 0) {
        f.pendingPopDelay -= dtS;
        if (f.pendingPopDelay <= 0) {
          f.pendingPopsLeft--;
          f.burstElapsed = 0;
          f.burstDuration = 0.08 + this.nextRand() * 0.11;
          f.burstStrength = f.pendingPopStrength;
          f.pendingPopDelay = 0.08 + this.nextRand() * 0.09;
          f.pendingPopStrength *= 0.78;
        }
      }

      if (f.burstDuration <= 0) {
        f.group.visible = false;
        continue;
      }

      const u = clamp01(f.burstElapsed / f.burstDuration);
      // Fast ignition spike, tapered ember tail
      const env = u < 0.12 ? u / 0.12 : Math.pow(1 - (u - 0.12) / 0.88, 1.35);
      // Organic high-frequency flicker
      const flicker =
        0.74 +
        0.26 *
          Math.sin(nowS * 92 + f.phaseOffset) *
          Math.cos(nowS * 57 + f.phaseOffset * 1.7);
      const intensity = env * flicker * f.burstStrength;

      if (intensity < 0.02) {
        f.group.visible = false;
        continue;
      }

      f.group.visible = true;

      // Length pulses more strongly than width; tapers slightly slower than radius as flame licks out
      const lenScale = f.sizeM * (0.55 + intensity * 1.65);
      const radScale = f.sizeM * (0.45 + intensity * 0.95) * (1 - u * 0.3);
      f.outerMesh.scale.set(radScale, lenScale, radScale);
      f.outerMesh.rotation.y = nowS * 14 + f.phaseOffset;

      // Blue-white hot core fades out earlier than the orange-amber outer tail
      const coreFactor = Math.max(0, 1 - u * 1.65) * intensity;
      if (coreFactor > 0.04) {
        f.innerMesh.visible = true;
        const innerLen = lenScale * (0.55 + 0.35 * (1 - u));
        const innerRad = radScale * 0.62;
        f.innerMesh.scale.set(innerRad, innerLen, innerRad);
        f.innerMesh.rotation.y = -nowS * 19 + f.phaseOffset;

        // Transition inner core from electric blue-white -> hot cream -> orange
        _colorA.copy(_coreBlue).lerp(_coreHot, clamp01(u * 2.2));
        f.innerMat.color.copy(_colorA).multiplyScalar(0.9 + coreFactor * 0.9);
        f.innerMat.opacity = clamp01(coreFactor * 1.15);
      } else {
        f.innerMesh.visible = false;
      }

      // Outer cone transitions from emitter color/hot gold -> deep orange-amber tail
      _colorB.copy(f.baseColor).lerp(_tailAmber, clamp01(u * 1.15));
      f.outerMat.color.copy(_colorB).multiplyScalar(0.75 + intensity * 0.95);
      f.outerMat.opacity = clamp01(intensity * 0.95);

      const lightContrib = intensity * (f.lightIntensity / Math.max(0.1, this.flameLightPeakIntensity || 1));
      if (lightContrib > peakLightFactor) peakLightFactor = lightContrib;
      avgCoreMix += coreFactor;
      activeFlames++;
    }

    if (this.flameLight) {
      if (activeFlames > 0 && peakLightFactor > 0.02) {
        this.flameLight.intensity = this.flameLightPeakIntensity * Math.min(1.5, peakLightFactor);
        const blueWeight = clamp01((avgCoreMix / activeFlames) * 0.6);
        this.flameLight.color.copy(_tailAmber).lerp(_coreBlue, blueWeight);
      } else {
        this.flameLight.intensity = 0;
      }
    }
  }

  private spawnParticle(
    pool: ParticlePool,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    grow: number,
    gravity: number,
    drag: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const idx = pool.cursor % pool.capacity;
    pool.cursor = (pool.cursor + 1) % pool.capacity;
    pool.posX[idx] = px;
    pool.posY[idx] = py;
    pool.posZ[idx] = pz;
    pool.velX[idx] = vx;
    pool.velY[idx] = vy;
    pool.velZ[idx] = vz;
    pool.age[idx] = 0;
    pool.life[idx] = life;
    pool.size[idx] = size;
    pool.grow[idx] = grow;
    pool.gravity[idx] = gravity;
    pool.drag[idx] = drag;
    pool.colR[idx] = r;
    pool.colG[idx] = g;
    pool.colB[idx] = b;
  }

  private updateParticles(telemetry: CarTelemetry, dtS: number): void {
    if (this.emitters.length === 0) return;

    const speedKmh = Math.max(0, telemetry.speedKmh || 0);
    const speedMs = Math.max(0, telemetry.speedMs || speedKmh / 3.6);
    const rpm = Math.max(0, telemetry.rpm || 0);
    const throttle = clamp01(telemetry.throttle || 0);
    const brake = clamp01(telemetry.brake || 0);
    const engineRunning = rpm > 350 && !telemetry.engineStalled && !telemetry.iceOff;
    const damage = telemetry.practiceDamage ?? telemetry.race?.damage;
    const brakeTemps = telemetry.brakeTempsC;

    // 1. Emit new particles from each configured emitter
    for (let i = 0; i < this.emitters.length; i++) {
      const em = this.emitters[i];
      const kind = em.entry.kind;

      if (kind === "exhaust_smoke" && this.smokePool) {
        if (!engineRunning) {
          em.smokeOwed = 0;
        } else {
          // Subtle condensation puffs at cold/idle + light haze under hard acceleration
          const idleRate = speedKmh < 35 ? (1 - speedKmh / 35) * 5.5 : 0;
          const accelRate = throttle > 0.7 && rpm > 3500 ? ((throttle - 0.7) / 0.3) * 11 : 0;
          const rate = (idleRate + accelRate) * em.intensity;
          em.smokeOwed = Math.min(4, em.smokeOwed + dtS * rate);

          while (em.smokeOwed >= 1) {
            em.smokeOwed -= 1;
            const spread = 0.35;
            const jetSpeed = 1.6 + throttle * 3.8;
            const airflowZ = -Math.min(speedMs * 0.42, 20);
            const isAccel = accelRate > idleRate;
            const darkFactor = isAccel ? 0.65 : 1.0;

            this.spawnParticle(
              this.smokePool,
              em.position.x + (this.nextRand() - 0.5) * 0.04,
              em.position.y + (this.nextRand() - 0.5) * 0.04,
              em.position.z + (this.nextRand() - 0.5) * 0.04,
              em.direction.x * jetSpeed + (this.nextRand() - 0.5) * spread,
              em.direction.y * jetSpeed + 0.35 + this.nextRand() * 0.45,
              em.direction.z * jetSpeed + airflowZ + (this.nextRand() - 0.5) * spread,
              0.38 + this.nextRand() * 0.32,
              em.sizeM * (0.75 + this.nextRand() * 0.35),
              1.65,
              0.45, // Gentle upward buoyancy
              2.2,
              em.color.r * darkFactor,
              em.color.g * darkFactor,
              em.color.b * darkFactor,
            );
          }
        }
        continue;
      }

      if (kind === "engine_smoke" && this.smokePool) {
        const dmgSeverity = damage ? Math.max(damage.front, damage.overall * 0.8) : 0;
        if (dmgSeverity <= 0.35) {
          em.smokeOwed = 0;
        } else {
          const rate = clamp01((dmgSeverity - 0.35) / 0.65) * 14 * em.intensity;
          em.smokeOwed = Math.min(4, em.smokeOwed + dtS * rate);
          const airflowZ = -Math.min(speedMs * 0.48, 22);
          while (em.smokeOwed >= 1) {
            em.smokeOwed -= 1;
            this.spawnParticle(
              this.smokePool,
              em.position.x + (this.nextRand() - 0.5) * 0.14,
              em.position.y + (this.nextRand() - 0.5) * 0.05,
              em.position.z + (this.nextRand() - 0.5) * 0.14,
              em.direction.x * 0.6 + (this.nextRand() - 0.5) * 0.65,
              em.direction.y * 1.1 + 0.8 + this.nextRand() * 0.6,
              em.direction.z * 0.6 + airflowZ,
              0.45 + this.nextRand() * 0.35,
              em.sizeM * (1.1 + this.nextRand() * 0.5),
              2.1,
              0.9,
              1.8,
              em.color.r,
              em.color.g,
              em.color.b,
            );
          }
        }
        continue;
      }

      if (kind === "brake_dust" || kind === "brake_sparks") {
        const hardBraking = brake > 0.45 && speedKmh > 40;
        if (!hardBraking) {
          em.smokeOwed = 0;
          em.sparkOwed = 0;
          continue;
        }

        const cornerTemp =
          em.corner !== null && brakeTemps
            ? (brakeTemps[em.corner] ?? 0)
            : brakeTemps
              ? Math.max(brakeTemps[0] ?? 0, brakeTemps[1] ?? 0, brakeTemps[2] ?? 0, brakeTemps[3] ?? 0)
              : 0;
        const brakeIntensity = ((brake - 0.45) / 0.55) * clamp01(speedKmh / 160) * em.intensity;
        const airflowZ = -Math.min(speedMs * 0.55, 26);

        // Dark brake dust puffs
        if (kind === "brake_dust" && this.smokePool) {
          em.smokeOwed = Math.min(3, em.smokeOwed + dtS * (4 + brakeIntensity * 12));
          while (em.smokeOwed >= 1) {
            em.smokeOwed -= 1;
            const outX = em.position.x >= 0 ? 0.55 : -0.55;
            this.spawnParticle(
              this.smokePool,
              em.position.x + (this.nextRand() - 0.5) * 0.06,
              em.position.y + (this.nextRand() - 0.5) * 0.06,
              em.position.z + (this.nextRand() - 0.5) * 0.06,
              em.direction.x * 1.1 + outX + (this.nextRand() - 0.5) * 0.7,
              em.direction.y * 0.8 + 0.25 + this.nextRand() * 0.55,
              em.direction.z * 1.1 + airflowZ * 0.85,
              0.24 + this.nextRand() * 0.22,
              em.sizeM * (0.7 + this.nextRand() * 0.4),
              1.4,
              -0.3,
              2.8,
              em.color.r,
              em.color.g,
              em.color.b,
            );
          }
        }

        // Glowing hot brake sparks when disc temperature exceeds 420 C
        const shouldSpark =
          this.sparkPool &&
          cornerTemp > 420 &&
          (kind === "brake_sparks" || (kind === "brake_dust" && !this.hasExplicitBrakeSparks));
        if (shouldSpark && this.sparkPool) {
          const tempFactor = clamp01((cornerTemp - 420) / 380);
          em.sparkOwed = Math.min(4, em.sparkOwed + dtS * (6 + brakeIntensity * tempFactor * 26));
          while (em.sparkOwed >= 1) {
            em.sparkOwed -= 1;
            const outSign = em.position.x >= 0 ? 1 : -1;
            this.spawnParticle(
              this.sparkPool,
              em.position.x + (this.nextRand() - 0.5) * 0.05,
              em.position.y + (this.nextRand() - 0.5) * 0.05,
              em.position.z + (this.nextRand() - 0.5) * 0.05,
              em.direction.x * 2.2 + outSign * (0.6 + this.nextRand() * 1.4) + (this.nextRand() - 0.5) * 1.1,
              em.direction.y * 1.8 + 0.8 + this.nextRand() * 2.1,
              em.direction.z * 2.4 + airflowZ + (this.nextRand() - 0.5) * 2.2,
              0.14 + this.nextRand() * 0.18,
              0.7 + this.nextRand() * 0.65,
              0,
              -6.8,
              1.2,
              _sparkHot.r,
              _sparkHot.g,
              _sparkHot.b,
            );
          }
        }
      }
    }

    // 2. Step smoke / dust instanced pool
    if (this.smokePool) {
      this.stepSmokePool(this.smokePool, dtS);
    }

    // 3. Step spark instanced pool
    if (this.sparkPool) {
      this.stepSparkPool(this.sparkPool, dtS);
    }
  }

  private stepSmokePool(pool: ParticlePool, dtS: number): void {
    let activeCount = 0;

    for (let i = 0; i < pool.capacity; i++) {
      const life = pool.life[i];
      if (life <= 0) continue;

      const age = pool.age[i] + dtS;
      if (age >= life) {
        pool.life[i] = 0;
        continue;
      }
      pool.age[i] = age;

      const damp = Math.exp(-pool.drag[i] * dtS);
      pool.velX[i] *= damp;
      pool.velY[i] = pool.velY[i] * damp + pool.gravity[i] * dtS;
      pool.velZ[i] *= damp;

      pool.posX[i] += pool.velX[i] * dtS;
      pool.posY[i] += pool.velY[i] * dtS;
      pool.posZ[i] += pool.velZ[i] * dtS;

      const u = age / life;
      // Grow softly then shrink to 0 over the final 30% so puffs vanish smoothly
      const fadeScale = u < 0.12 ? u / 0.12 : u > 0.7 ? (1 - u) / 0.3 : 1;
      const radius = Math.max(0.001, pool.size[i] * (1 + pool.grow[i] * u) * fadeScale);

      _vecA.set(pool.posX[i], pool.posY[i], pool.posZ[i]);
      _quatA.identity();
      _vecB.set(radius, radius, radius);
      _matA.compose(_vecA, _quatA, _vecB);

      pool.mesh.setMatrixAt(activeCount, _matA);
      _colorA.setRGB(pool.colR[i], pool.colG[i], pool.colB[i]);
      pool.mesh.setColorAt(activeCount, _colorA);
      activeCount++;
    }

    pool.mesh.count = activeCount;
    pool.mesh.visible = activeCount > 0;
    if (activeCount > 0) {
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.mesh.instanceColor) pool.mesh.instanceColor.needsUpdate = true;
    }
  }

  private stepSparkPool(pool: ParticlePool, dtS: number): void {
    let activeCount = 0;

    for (let i = 0; i < pool.capacity; i++) {
      const life = pool.life[i];
      if (life <= 0) continue;

      const age = pool.age[i] + dtS;
      if (age >= life) {
        pool.life[i] = 0;
        continue;
      }
      pool.age[i] = age;

      const damp = Math.exp(-pool.drag[i] * dtS);
      pool.velX[i] *= damp;
      pool.velY[i] = pool.velY[i] * damp + pool.gravity[i] * dtS;
      pool.velZ[i] *= damp;

      pool.posX[i] += pool.velX[i] * dtS;
      pool.posY[i] += pool.velY[i] * dtS;
      pool.posZ[i] += pool.velZ[i] * dtS;

      const u = age / life;
      const fade = 1 - u;

      _vecA.set(pool.posX[i], pool.posY[i], pool.posZ[i]);
      _vecB.set(pool.velX[i], pool.velY[i], pool.velZ[i]);
      const speed = _vecB.length();
      if (speed > 1e-4) {
        _vecB.multiplyScalar(1 / speed);
        _quatA.setFromUnitVectors(_zAxis, _vecB);
      } else {
        _quatA.identity();
      }

      const stretch = Math.min(3.2, 0.7 + speed * 0.1) * pool.size[i];
      const thickness = Math.max(0.25, fade) * pool.size[i];
      _vecB.set(thickness, thickness, stretch);
      _matA.compose(_vecA, _quatA, _vecB);

      pool.mesh.setMatrixAt(activeCount, _matA);
      // Additive fade: bright yellow-white -> deep orange -> black (transparent)
      _colorA.copy(_sparkHot).lerp(_sparkCool, clamp01(u * 1.4)).multiplyScalar(fade * fade);
      pool.mesh.setColorAt(activeCount, _colorA);
      activeCount++;
    }

    pool.mesh.count = activeCount;
    pool.mesh.visible = activeCount > 0;
    if (activeCount > 0) {
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.mesh.instanceColor) pool.mesh.instanceColor.needsUpdate = true;
    }
  }

  update(telemetry: CarTelemetry, ctx: CarExtFxFrameContext): void {
    if (!this.found) return;

    const dtS = Number.isFinite(ctx.dtS) && ctx.dtS > 0 ? Math.min(0.1, ctx.dtS) : 0;
    const nowS = Number.isFinite(ctx.nowS) ? ctx.nowS : 0;

    if (telemetry.runId !== undefined && telemetry.runId !== this.lastRunId) {
      this.lastRunId = telemetry.runId;
      this.clearActiveState();
    }

    this.updateFlames(telemetry, dtS, nowS);
    this.updateParticles(telemetry, dtS);

    this.prevThrottle = clamp01(telemetry.throttle || 0);
    this.prevGear = telemetry.gear | 0;
    this.prevRpm = Math.max(0, telemetry.rpm || 0);
    this.hasPrev = true;
  }

  dispose(): void {
    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
    for (let i = 0; i < this.flames.length; i++) {
      this.flames[i].outerMat.dispose();
      this.flames[i].innerMat.dispose();
    }
    this.flames.length = 0;

    if (this.flameOuterGeom) this.flameOuterGeom.dispose();
    if (this.flameInnerGeom) this.flameInnerGeom.dispose();
    if (this.flameTexture) this.flameTexture.dispose();

    if (this.smokePool) {
      this.smokePool.geometry.dispose();
      this.smokePool.material.dispose();
      this.smokePool.mesh.dispose();
    }
    if (this.sparkPool) {
      this.sparkPool.geometry.dispose();
      this.sparkPool.material.dispose();
      this.sparkPool.mesh.dispose();
    }
    this.emitters.length = 0;
  }
}
