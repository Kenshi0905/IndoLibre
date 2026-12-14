import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
// Types only: the values come in as arguments, so this chunk shares no module with WebGL's at run time
import type {
  GpuGroundGlow,
  GpuParticleGroup,
  GpuParticleSpawn,
  GpuParticlesGpu,
  GpuParticlesOptions,
} from "../gpu-particles-gpu";
import { beamsSum, localLamps, nodeMaterial, ref } from "./effects";
import { copiedWhenDrawn } from "./viewport-copy";

/*
 * Ultra's particles on the GPU (gpu-particles-gpu.ts). The CPU queues spawns; each frame they go up in one buffer and
 *
 * 1. inject  expands each spawn into its `count` particles (hashed jitter) in its group's ring of slots
 * 2. update  moves every live particle: the air takes its velocity (wind across, `rise` up) at its drag rate, gravity
 *            pulls, and one that bounces comes off the road at its spawn's height, losing speed until it lies still
 *
 * and the draws read the same buffers: soft puffs (lit by the sun round a sphere's normal, the lamps and the beams,
 * fading against the scene's depth), glowing streaks stretched along their motion, and solid chunks. A group draws only the slots its ring has reached, and nothing once all are long dead.
 *
 * The two passes go out as one dispatch a frame, so a frame costs one command encoder and one submit rather than two;
 * a frame with no spawns, or with nothing alive, leaves out the pass it does not need, as before.
 */

type N = any;

const {
  Fn,
  If,
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  hash,
  instanceIndex,
  length,
  max,
  mix,
  normalize,
  perspectiveDepthToViewZ,
  positionGeometry,
  positionView,
  pow,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  storage,
  texture,
  uint,
  uniform,
  uniformArray,
  uv,
  varyingProperty,
  vec2,
  vec3,
  vec4,
  viewportDepthTexture,
} = TSL as N;

/** Slots per group: about 120k particles in all */
const GROUP_CAP: Record<GpuParticleGroup, number> = { soft: 98304, glow: 16384, solid: 8192 };
const GROUPS: readonly GpuParticleGroup[] = ["soft", "glow", "solid"];
/** Spawns a frame (each up to MAX_K particles) */
const MAX_RECORDS = 4096;
const MAX_K = 8;
/** vec4s a spawn record takes */
const REC = 8;
const GROUND_GLOWS = 4;
/** Seconds the draws stay on with nothing alive, for the session's precompile */
const WARM_S = 15;
/** Soft puffs: the sun's share on the lit side, and the daylight's on every side (smoke) */
const SMOKE_SUN = 1.25;
const SMOKE_SKY = 0.72;
/** Glow streaks: seconds of motion a streak's length shows */
const STREAK_S = 0.022;

/** `reversedDepth`: the renderer's depth buffer is reversed (a float target: the soft edges' depth copy must match it) */
export function createGpuParticles(opts: GpuParticlesOptions, reversedDepth: boolean): GpuParticlesGpu {
  const total = GROUPS.reduce((n, g) => n + GROUP_CAP[g], 0);
  const offset = {} as Record<GpuParticleGroup, number>;
  {
    let at = 0;
    for (const g of GROUPS) {
      offset[g] = at;
      at += GROUP_CAP[g];
    }
  }
  const arr = () => storage(new THREE.StorageInstancedBufferAttribute(total, 4), "vec4", total) as N;
  const P = arr(); // position, age
  const V = arr(); // velocity, life (0: dead)
  const S = arr(); // size at birth, at death, opacity, the road's height under it
  const R = arr(); // spin, spin rate, glow, glow fade
  const C = arr(); // colour, then a soft puff's lighting share (0: the spray's) or a glow streak's trail flag
  const F = arr(); // drag, gravity, rise, bounce
  const recAttr = new THREE.StorageInstancedBufferAttribute(MAX_RECORDS * REC, 4);
  const recs = recAttr.array as Float32Array;
  const Rec = storage(recAttr, "vec4", MAX_RECORDS * REC) as N;

  const uRecords = uniform(0, "uint") as N;
  const uSeed = uniform(0) as N;
  const uDt = uniform(0) as N;
  const uWind = uniform(new THREE.Vector2()) as N;
  const uClear = uniform(0) as N;
  /** The player's car's velocity (m/s): a flame's streak shows its motion against it */
  const uViewVel = uniform(new THREE.Vector3()) as N;
  /** The camera's own velocity (m/s): a trail shows its motion as the camera sees it */
  const uCamVel = uniform(new THREE.Vector3()) as N;

  // 1. inject
  const injectPass = Fn(() => {
    const r = instanceIndex.div(uint(MAX_K)).toVar();
    const k = instanceIndex.mod(uint(MAX_K)).toVar();
    const base = r.min(uint(MAX_RECORDS - 1)).mul(uint(REC)).toVar();
    const meta = Rec.element(base.add(uint(6))).toVar(); // count, first slot in the ring, group offset, group size
    If(r.lessThan(uRecords).and(float(k).lessThan(meta.x)), () => {
    const jit = Rec.element(base.add(uint(7))).toVar(); // position, velocity and size jitter, seed
    const slot = uint(meta.z).add(uint(meta.y).add(k).mod(uint(meta.w))).toVar();
    const seed = jit.w.mul(13.17).add(float(k).mul(7.31)).add(uSeed).toVar();
    const rnd = (n: number): N => hash(seed.add(n * 3.71)).sub(0.5);
    // The first of a spawn's particles sits where the CPU put it; the others spread round it
    const spread = select(k.equal(uint(0)), float(0), float(1));
    const dir = vec3(rnd(1), rnd(2), rnd(3)).mul(2.0).mul(spread);
    const p = Rec.element(base);
    const v = Rec.element(base.add(uint(1)));
    const s = Rec.element(base.add(uint(2)));
    const sj = float(1).add(rnd(5).mul(jit.z).mul(spread));
    P.element(slot).assign(vec4(p.xyz.add(dir.mul(jit.x)), 0));
    V.element(slot).assign(vec4(v.xyz.add(vec3(rnd(6), rnd(7).mul(0.6), rnd(8)).mul(2.0).mul(jit.y).mul(spread)), v.w.mul(float(1).add(rnd(9).mul(0.3).mul(spread)))));
    S.element(slot).assign(vec4(s.x.mul(sj), s.y.mul(sj), s.z, s.w));
    const rr = Rec.element(base.add(uint(3)));
    R.element(slot).assign(vec4(rr.x.add(rnd(10).mul(6.2832).mul(spread)), rr.y, rr.z, rr.w));
    C.element(slot).assign(Rec.element(base.add(uint(4))));
    F.element(slot).assign(Rec.element(base.add(uint(5))));
    });
  })().compute(MAX_RECORDS * MAX_K);

  // 2. update
  const updatePass = Fn(() => {
    const v = V.element(instanceIndex).toVar();
    const p = P.element(instanceIndex).toVar();
    const age = p.w.add(uDt).toVar();
    If(v.w.greaterThan(0.0).and(age.greaterThanEqual(v.w).or(uClear.greaterThan(0.5))), () => {
      V.element(instanceIndex).assign(vec4(0, 0, 0, 0));
    }).ElseIf(v.w.greaterThan(0.0), () => {
    const f = F.element(instanceIndex).toVar();
    const take = float(1).sub(exp(f.x.negate().mul(uDt)));
    const vel = v.xyz.add(vec3(uWind.x, f.z, uWind.y).sub(v.xyz).mul(take)).toVar();
    vel.y.subAssign(f.y.mul(uDt));
    const pos = p.xyz.add(vel.mul(uDt)).toVar();
    const ground = S.element(instanceIndex).w;
    If(f.w.greaterThan(0.0).and(pos.y.lessThan(ground)), () => {
      pos.y.assign(ground);
      If(vel.y.lessThan(0.0), () => {
        vel.y.assign(vel.y.negate().mul(f.w));
        vel.x.mulAssign(0.62);
        vel.z.mulAssign(0.62);
      });
      // Too slow to leave the road again: it slides to a stop
      If(vel.y.lessThan(0.45), () => {
        vel.y.assign(0);
        vel.x.mulAssign(exp(uDt.mul(-7.0)));
        vel.z.mulAssign(exp(uDt.mul(-7.0)));
      });
    });
    P.element(instanceIndex).assign(vec4(pos, age));
    V.element(instanceIndex).assign(vec4(vel, v.w));
    });
  })().compute(total);

  // -------------------------------------------------------------------------------------------------------------------
  // Drawing

  const camRight = (): N => (cameraWorldMatrix as N).element(0).xyz;
  const camUp = (): N => (cameraWorldMatrix as N).element(1).xyz;
  const camBack = (): N => (cameraWorldMatrix as N).element(2).xyz;
  const u = opts.light;
  const uAmbient = ref(u, "uAmbient", "color");
  const uLamp = ref(u, "uLamp", "color");
  const uSunDir = ref(u, "uSunDir", "vec3");
  const uSunColor = ref(u, "uSunColor", "color");
  const uBeamScale = ref(u, "uBeamScale", "float");
  const uGlow = ref(u, "uGlow", "color");
  const uDaylight = TSL.reference("value", "float", opts.daylight) as N;
  const noise = texture(u.uNoise.value as THREE.Texture) as N;

  /** A particle's state as the draws read it: alive, its life so far (0..1), its size and opacity now */
  const read = (group: GpuParticleGroup) => {
    const idx = instanceIndex.add(uint(offset[group])).toVar();
    const v = V.element(idx).toVar();
    const p = P.element(idx).toVar();
    const s = S.element(idx).toVar();
    const rr = R.element(idx).toVar();
    const alive = v.w.greaterThan(0.0);
    const t = clamp(p.w.div(max(v.w, 1e-4)), 0.0, 1.0).toVar();
    const grow = float(1).sub(float(1).sub(t).mul(float(1).sub(t)));
    const size = select(alive, mix(s.x, s.y, grow), float(0)).toVar();
    return { idx, v, p, s, rr, t, size, spin: rr.x.add(rr.y.mul(p.w)) };
  };
  const quadCorner = (spin: N, size: N): N => {
    const q = positionGeometry.xy as N;
    const c = cos(spin);
    const sn = sin(spin);
    return vec2(c.mul(q.x).sub(sn.mul(q.y)), sn.mul(q.x).add(c.mul(q.y))).mul(size);
  };
  const viewDepth = (p: N): N => (cameraViewMatrix as N).mul(vec4(p, 1.0)).z.negate();
  /** The scene's depth behind a fragment, as a distance in front of the camera (m) */
  const depthCopy = new THREE.DepthTexture(1, 1);
  if (reversedDepth) depthCopy.type = THREE.FloatType;
  // (copied only for a frame being drawn, from the target it is drawn into: viewport-copy.ts)
  const sceneGap = (): N =>
    positionView.z.sub(perspectiveDepthToViewZ(copiedWhenDrawn(viewportDepthTexture(screenUV, null, depthCopy) as N), cameraNear, cameraFar));

  // Soft puffs: smoke, spray, dust, steam
  const soft = (): THREE.Material => {
    const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "GPU_SOFT_PARTICLES", { transparent: true, depthWrite: false });
    const vAlpha = varyingProperty("float", "vGpAlpha") as N;
    const vLight = varyingProperty("vec3", "vGpLight") as N;
    const vAlbedo = varyingProperty("vec3", "vGpAlbedo") as N;
    const vGlow = varyingProperty("vec3", "vGpGlow") as N;
    const vHeight = varyingProperty("float", "vGpHeight") as N;
    const vSize = varyingProperty("float", "vGpSize") as N;
    const vSeed = varyingProperty("float", "vGpSeed") as N;
    const vSmoke = varyingProperty("float", "vGpSmoke") as N;
    m.positionNode = Fn(() => {
      const a = read("soft");
      // Faded out at the lens, and gone before it fills the screen: a puff the camera is inside costs a full screen of
      // blending for nothing
      const near = smoothstep(0.5, 2.2, viewDepth(a.p.xyz).sub(a.size.mul(0.35))).toVar();
      const off = quadCorner(a.spin, a.size.mul(select(near.greaterThan(0.01), float(1), float(0)))).toVar();
      const world = a.p.xyz.add(camRight().mul(off.x)).add(camUp().mul(off.y)).toVar();
      const col = C.element(a.idx).toVar();
      vHeight.assign(world.y.sub(a.s.w));
      vSize.assign(a.size);
      vSeed.assign(a.rr.x);
      vSmoke.assign(col.w);
      // In over the first hundredths of its life, holding, thinning to nothing; never across the lens
      vAlpha.assign(a.s.z.mul(smoothstep(0.0, 0.08, a.t)).mul(float(1).sub(smoothstep(0.4, 1.0, a.t))).mul(near));
      const view = normalize(a.p.xyz.sub(cameraPosition));
      const beams = beamsSum(a.p.xyz, view, u, 0.8, 0.95, (vd: N) => float(0.3).add(pow(max(vd.negate(), 0.0), 4.0).mul(1.7)));
      // The spray's light (tyre-spray.ts) and the smoke's (the daylight; the sun on its lit side, per pixel)
      const towardSun = pow(max(dot(view, uSunDir), 0.0), 5.0).mul(1.6);
      const sprayLight = uAmbient.add(uSunColor.mul(float(0.2).add(towardSun)));
      const smokeLight = vec3(uDaylight.mul(SMOKE_SKY)).add(uSunColor.mul(towardSun.mul(0.5)));
      vLight.assign(mix(sprayLight, smokeLight, col.w).add(localLamps(a.p.xyz, u, uLamp)).add(beams.mul(uBeamScale)));
      vAlbedo.assign(col.rgb);
      vGlow.assign(uGlow.mul(a.rr.z.mul(exp(a.p.w.mul(a.rr.w).negate()))));
      return world;
    })();
    const q = uv().sub(0.5).toVar();
    const r = length(q).mul(2.0).toVar();
    const body = float(1).sub(smoothstep(0.1, 1.0, r));
    const drift = vec2(sin(vSeed), cos(vSeed)).mul(0.37);
    const wisp = noise.sample(q.mul(0.8).add(drift)).r.mul(0.6).add(noise.sample(q.mul(2.1).sub(drift.yx)).r.mul(0.4));
    // The puff as a soft ball: its normal round the sphere, the sun on the side that faces it
    const nz = sqrt(max(float(1).sub(r.mul(r)), 0.0));
    const n = normalize(camRight().mul(q.x.mul(2.0)).add(camUp().mul(q.y.mul(2.0))).add(camBack().mul(nz)));
    // (a fractional power of a negative rounding error is NaN, and one NaN pixel blacks out the bloom)
    const lit = pow(max(dot(n, uSunDir).mul(0.5).add(0.5), 1e-4), 1.5);
    const sun = uSunColor.mul(lit.mul(SMOKE_SUN)).mul(vSmoke);
    m.colorNode = vAlbedo.mul(vLight.add(sun)).add(vGlow);
    const fadeIn = opts.softEdges ? clamp(sceneGap().div(max(vSize.mul(0.35), 0.15)), 0.0, 1.0) : float(1);
    const a = body
      .mul(sqrt(body))
      .mul(float(0.3).add(wisp.mul(0.95)))
      .mul(vAlpha)
      .mul(smoothstep(0.0, float(0.2).add(vSize.mul(0.3)), vHeight))
      .mul(fadeIn);
    m.opacityNode = select(r.lessThan(1.0), a, float(0.0));
    m.alphaTest = 0.003;
    m.fog = true;
    return m;
  };

  // Glowing streaks: sparks (trails), exhaust flames (stretched)
  const glow = (): THREE.Material => {
    const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "GPU_GLOW_PARTICLES", {
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const vColor = varyingProperty("vec3", "vGpGlowColor") as N;
    const vTrail = varyingProperty("float", "vGpGlowTrail") as N;
    m.positionNode = Fn(() => {
      const a = read("glow");
      const view = normalize(a.p.xyz.sub(cameraPosition)).toVar();
      const seen = a.v.xyz.sub(uViewVel).toVar();
      const speed = length(seen);
      const along = select(speed.greaterThan(0.05), seen.div(max(speed, 0.05)), camUp()).toVar();
      const axis = along.sub(view.mul(dot(along, view))).toVar();
      const axisN = select(length(axis).greaterThan(0.02), normalize(axis), camUp()).toVar();
      // (view × axis: the quad faces the camera, as the billboards' right × up does)
      const side = normalize(cross(view, axisN).add(vec3(1e-5, 0, 0)));
      const q = positionGeometry.xy as N;
      const len = a.size.add(speed.mul(STREAK_S)).mul(select(a.size.greaterThan(0.0), float(1), float(0)));
      const world = a.p.xyz.add(axisN.mul(q.y.mul(len))).add(side.mul(q.x.mul(a.size)));
      // A trail (the sparks): from where it was STREAK_S ago, as the moving camera saw it, to where it is now. Both ends
      // are real points, so its length on screen is the true projection of that motion and one flying at the lens is
      // a dot. Its tail stays in front of the camera (at no less than half the head's depth), so it never reaches past
      // the lens. Its width and end caps are its size, across the part of its motion the camera sees sideways
      const seg = a.v.xyz.sub(uCamVel).mul(STREAK_S).toVar();
      const headDepth = viewDepth(a.p.xyz).toVar();
      const recede = dot(seg, camBack().negate()).toVar();
      const keep = select(recede.greaterThan(headDepth.mul(0.5)), headDepth.mul(0.5).div(max(recede, 1e-4)), float(1));
      const motion = seg.mul(keep).toVar();
      const sideways = motion.sub(view.mul(dot(motion, view))).toVar();
      const sidewaysN = select(length(sideways).greaterThan(1e-4), normalize(sideways), camUp()).toVar();
      const breadth = normalize(cross(view, sidewaysN).add(vec3(1e-5, 0, 0)));
      const trailWorld = a.p.xyz
        .sub(motion.mul(float(0.5).sub(q.y)))
        .add(sidewaysN.mul(q.y.mul(a.size)))
        .add(breadth.mul(q.x.mul(a.size)));
      const colour = C.element(a.idx).toVar();
      const trail = colour.w.greaterThan(0.5);
      vTrail.assign(select(trail, float(1), float(0)));
      // Cooling as it flies: white-yellow to orange to a dull red
      const col = colour.rgb;
      const fade = a.s.z.mul(pow(max(float(1).sub(a.t), 1e-4), 1.5)).mul(smoothstep(0.3, 1.2, viewDepth(a.p.xyz)));
      vColor.assign(col.mul(vec3(1.0, float(1).sub(a.t.mul(0.55)), float(1).sub(a.t.mul(0.9)))).mul(fade));
      return select(trail, trailWorld, world);
    })();
    const q = uv().sub(0.5).toVar();
    const across = float(1).sub(smoothstep(0.0, 0.5, abs(q.x)));
    const lengthwise = float(1).sub(smoothstep(0.25, 0.5, abs(q.y)));
    // A trail is brightest at the spark, dimmer back where it was (a stretched streak is even: the mix gives 1)
    const towardHead = mix(float(1), float(0.35).add(q.y.add(0.5).mul(0.65)), vTrail);
    m.colorNode = vColor.mul(across.mul(across).mul(lengthwise).mul(towardHead));
    m.opacityNode = float(1);
    m.fog = false;
    return m;
  };

  // Solid chunks: gravel, clods of dirt and grass
  const solid = (): THREE.Material => {
    const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "GPU_SOLID_PARTICLES", { transparent: false, depthWrite: true });
    const vAlbedo = varyingProperty("vec3", "vGpChunk") as N;
    m.positionNode = Fn(() => {
      const a = read("solid");
      // Nothing thrown lands on the lens: a chunk this close to the camera is not drawn
      const off = quadCorner(a.spin, a.size.mul(smoothstep(1.2, 1.8, viewDepth(a.p.xyz))));
      vAlbedo.assign(C.element(a.idx).rgb);
      return a.p.xyz.add(camRight().mul(off.x)).add(camUp().mul(off.y));
    })();
    const q = uv().sub(0.5).toVar();
    // A rough stone: a lumpy outline, lit round its normal
    const ang = TSL.atan(q.y, q.x);
    const edge = float(0.36).add(sin(ang.mul(3.0)).mul(0.05)).add(cos(ang.mul(5.0)).mul(0.04));
    const r = length(q);
    const nz = sqrt(max(float(1).sub(r.div(edge).mul(r.div(edge))), 0.0));
    const n = normalize(camRight().mul(q.x).add(camUp().mul(q.y)).add(camBack().mul(nz.mul(edge))));
    const lit = max(dot(n, uSunDir), 0.0);
    m.colorNode = vAlbedo.mul(vec3(uDaylight.mul(0.55)).add(uSunColor.mul(lit.mul(2.2))).add(uLamp));
    m.opacityNode = select(r.lessThan(edge), float(1), float(0));
    m.alphaTest = 0.5;
    m.fog = true;
    return m;
  };

  const quad = new THREE.PlaneGeometry(1, 1);
  const group = new THREE.Group();
  group.name = "gpu-particles";
  const meshes = {} as Record<GpuParticleGroup, THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>>;
  const builders: Record<GpuParticleGroup, () => THREE.Material> = { soft, glow, solid };
  const ORDER: Record<GpuParticleGroup, number> = { solid: 0, soft: 2, glow: 4 };
  for (const g of GROUPS) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.getAttribute("position"));
    geometry.setAttribute("uv", quad.getAttribute("uv"));
    // At least one (dead, drawing nothing) instance: the session's precompile builds the pipeline with the scene's
    geometry.instanceCount = 1;
    const mesh = new THREE.Mesh(geometry, builders[g]());
    mesh.name = `gpu-particles-${g}`;
    mesh.frustumCulled = false;
    mesh.renderOrder = ORDER[g];
    meshes[g] = mesh;
    group.add(mesh);
  }

  // The spark contacts' glow on the road
  const glowSpots = Array.from({ length: GROUND_GLOWS }, () => new THREE.Vector4());
  const glowLevels = Array.from({ length: GROUND_GLOWS }, () => new THREE.Vector4());
  const glowMesh = (() => {
    const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "GPU_SPARK_GLOW", {
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const spots = uniformArray(glowSpots, "vec4") as N;
    const levels = uniformArray(glowLevels, "vec4") as N;
    const vLevel = varyingProperty("float", "vGpSpot") as N;
    m.positionNode = Fn(() => {
      const spot = spots.element(instanceIndex);
      vLevel.assign(levels.element(instanceIndex).x);
      const q = positionGeometry.xy as N;
      // Facing up (x across, -y along: the quad's front to the sky)
      return spot.xyz.add(vec3(q.x, 0.0, q.y.negate()).mul(spot.w.mul(2.0))).add(vec3(0, 0.02, 0));
    })();
    const q = uv().sub(0.5).mul(2.0);
    const fall = exp(dot(q, q).mul(-4.5));
    m.colorNode = vec3(1.0, 0.42, 0.1).mul(fall.mul(vLevel));
    m.opacityNode = float(1);
    m.fog = false;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.getAttribute("position"));
    geometry.setAttribute("uv", quad.getAttribute("uv"));
    geometry.instanceCount = GROUND_GLOWS;
    const mesh = new THREE.Mesh(geometry, m);
    mesh.name = "gpu-particles-spark-glow";
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    group.add(mesh);
    return mesh;
  })();

  // -------------------------------------------------------------------------------------------------------------------
  // The CPU's side: queued spawns, the rings, and when a group has anything left to draw

  let records = 0;
  let seed = 0;
  const cursor = { soft: 0, glow: 0, solid: 0 } as Record<GpuParticleGroup, number>;
  const reached = { soft: 0, glow: 0, solid: 0 } as Record<GpuParticleGroup, number>;
  /** When the group's last particle is surely dead (s, on the update clock) */
  const quietAt = { soft: 0, glow: 0, solid: 0 } as Record<GpuParticleGroup, number>;
  let clock = 0;
  let anyLive = false;
  let clearNext = false;
  let spawnedWindow = 0;
  let windowStart = 0;
  let recent = 0;
  /*
   * The frame's passes, as one dispatch. `renderer.compute(array)` records them into a single command encoder and a
   * single compute pass and submits once (three's WebGPUBackend beginCompute/finishCompute), rather than an encoder
   * and a submit each. A compute pass runs its dispatches in order, so inject still lands its particles before update
   * moves them. The array is held and refilled, not built each frame: three keys the pass's encoder off it. A frame
   * with no spawns leaves inject out, as before, and a frame with nothing alive dispatches nothing at all.
   */
  const framePasses: N[] = [];
  /** Both passes, to build their pipelines ahead of the first frame (`warm`) */
  const warmPasses = [injectPass, updatePass];

  const api: GpuParticlesGpu = {
    object: group,
    groundGlows: GROUND_GLOWS,
    get recentSpawns() {
      return recent;
    },
    spawn(g, s: GpuParticleSpawn) {
      if (records >= MAX_RECORDS || !(s.life > 0)) return;
      const k = Math.max(1, Math.min(MAX_K, Math.round(s.count)));
      const cap = GROUP_CAP[g];
      const o = records * REC * 4;
      recs[o] = s.x;
      recs[o + 1] = s.y;
      recs[o + 2] = s.z;
      recs[o + 4] = s.vx;
      recs[o + 5] = s.vy;
      recs[o + 6] = s.vz;
      recs[o + 7] = s.life;
      recs[o + 8] = s.size0;
      recs[o + 9] = s.size1;
      recs[o + 10] = s.alpha;
      recs[o + 11] = s.ground;
      recs[o + 12] = s.spin;
      recs[o + 13] = s.spinRate;
      recs[o + 14] = s.glow;
      recs[o + 15] = s.glowFade;
      recs[o + 16] = s.r;
      recs[o + 17] = s.g;
      recs[o + 18] = s.b;
      // (a glow streak reads no lighting share: its slot carries the trail flag)
      recs[o + 19] = g === "glow" ? s.trail : s.solidLight;
      recs[o + 20] = s.drag;
      recs[o + 21] = s.gravity;
      recs[o + 22] = s.rise;
      recs[o + 23] = s.bounce;
      recs[o + 24] = k;
      recs[o + 25] = cursor[g];
      recs[o + 26] = offset[g];
      recs[o + 27] = cap;
      recs[o + 28] = s.posJitter;
      recs[o + 29] = s.velJitter;
      recs[o + 30] = s.sizeJitter;
      recs[o + 31] = (seed = (seed + 1) % 65536);
      records++;
      cursor[g] = (cursor[g] + k) % cap;
      reached[g] = Math.min(cap, reached[g] + k);
      quietAt[g] = Math.max(quietAt[g], clock + s.life * 1.35 + 0.1);
      spawnedWindow += k;
    },
    setGroundGlow(slot: number, gg: GpuGroundGlow) {
      if (slot < 0 || slot >= GROUND_GLOWS) return;
      glowSpots[slot].set(gg.x, gg.y, gg.z, gg.radius);
      glowLevels[slot].x = gg.intensity > 0 ? gg.intensity : 0;
      glowMesh.visible = clock < WARM_S || glowLevels.some((l) => l.x > 0);
    },
    setViewVelocity(x: number, y: number, z: number) {
      (uViewVel.value as THREE.Vector3).set(x, y, z);
    },
    setCameraVelocity(x: number, y: number, z: number) {
      (uCamVel.value as THREE.Vector3).set(x, y, z);
    },
    setWind(x: number, z: number) {
      (uWind.value as THREE.Vector2).set(x, z);
    },
    update(r: unknown, dt: number) {
      const gpu = r as THREE.WebGPURenderer;
      const d = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
      clock += d;
      if (clock - windowStart >= 1) {
        recent = spawnedWindow / Math.max(1e-3, clock - windowStart);
        spawnedWindow = 0;
        windowStart = clock;
      }
      framePasses.length = 0;
      if (records > 0) {
        recAttr.clearUpdateRanges();
        recAttr.addUpdateRange(0, records * REC * 4);
        recAttr.needsUpdate = true;
        uRecords.value = records;
        uSeed.value = (uSeed.value + 17.13) % 1000;
        framePasses.push(injectPass);
        records = 0;
      }
      let live = false;
      for (const g of GROUPS) {
        const on = clock < quietAt[g];
        if (!on && reached[g] > 0) {
          // Every particle of the group is dead: its ring starts over, and it draws nothing
          reached[g] = 0;
          cursor[g] = 0;
        }
        meshes[g].geometry.instanceCount = Math.max(1, reached[g]);
        // Nothing alive: no draw (the soft edges' depth copy breaks the scene's pass).
        // The first seconds keep the dead instance drawn so the session's precompile builds the pipelines
        meshes[g].visible = reached[g] > 0 || clock < WARM_S;
        live ||= on;
      }
      if (live || anyLive || clearNext) {
        uDt.value = d;
        uClear.value = clearNext ? 1 : 0;
        framePasses.push(updatePass);
      }
      if (framePasses.length > 0) void gpu.compute(framePasses);
      if (clearNext) {
        clearNext = false;
        for (const g of GROUPS) quietAt[g] = 0;
      }
      anyLive = live;
    },
    clear() {
      records = 0;
      clearNext = true;
    },
    async warm(r: unknown) {
      // Builds the compute pipelines (no records: the inject pass does nothing; nothing is alive to move)
      const gpu = r as THREE.WebGPURenderer;
      await gpu.computeAsync(warmPasses);
    },
    dispose() {
      group.removeFromParent();
      for (const g of GROUPS) {
        meshes[g].geometry.dispose();
        meshes[g].material.dispose();
      }
      glowMesh.geometry.dispose();
      (glowMesh.material as THREE.Material).dispose();
      quad.dispose();
      depthCopy.dispose();
    },
  };
  return api;
}

