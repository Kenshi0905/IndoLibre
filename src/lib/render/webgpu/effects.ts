import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
// Types only: the values come in as arguments, so this chunk shares no module with WebGL's at run time
import type { EffectsGpu, FxUniforms, WindscreenGpu } from "../effects-gpu";
import { copiedWhenDrawn } from "./viewport-copy";

/*
 * The effects drawn with raw GLSL ShaderMaterials (rain-fx.ts, tyre-spray.ts, headlight-cones.ts, sim/visual-fx.ts,
 * windscreen-water.ts) as TSL node materials: the same maths, reading the same `{ value }` uniforms the GLSL reads, so
 * the effects' own code keeps writing those whichever renderer draws. The rain's camera-wrapped streaks started from
 * adamikoo's TSL rain in PR #212.
 *
 * Each GLSL vertex shader's per-vertex results go to the fragment stage as varyings (`varyingProperty` assigned in the
 * position node, or `varying()`), so the per-vertex lighting (four headlight beams) is not redone per pixel.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; the graphs are checked when
// three builds them
type N = any;

const {
  Discard,
  Fn,
  depth,
  If,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  mod,
  modelViewMatrix,
  normalGeometry,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  reference,
  referenceAttribute,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  uniformArray,
  uv,
  varying,
  varyingProperty,
  vec2,
  vec3,
  vec4,
  viewportTexture,
} = TSL as N;

/** A `{ value }` uniform of the effect's, read every draw (the effect may replace its value, not only change it) */
export const ref = (u: FxUniforms, name: string, type: string): N => reference("value", type, u[name]);

/**
 * A texture uniform the effect may point at another texture (a render target's after a resize, the grid's after a
 * rebuild): the node follows it every frame. `fallback` stands in while the uniform holds none yet
 */
export function liveTexture(u: FxUniforms, name: string, fallback: THREE.Texture): N {
  const node = texture((u[name].value as THREE.Texture | null) ?? fallback) as N;
  node.onRenderUpdate(() => (u[name].value as THREE.Texture | null) ?? fallback);
  return node;
}

let blank: THREE.DataTexture | null = null;
export const blankTexture = (): THREE.DataTexture => {
  if (!blank) {
    blank = new THREE.DataTexture(new Uint8Array([0, 128, 128, 255]), 1, 1);
    blank.needsUpdate = true;
  }
  return blank;
};

let blankLinear: THREE.DataTexture | null = null;
/**
 * `blankTexture` sampled with filtering, standing in for a render target (filtered: three reads it with a sampler,
 * where a nearest-filtered texture is read texel by texel). A material is built with the stand-in on its first draw
 * and again with the target later, so they must make the same shader, or the second build is another pipeline
 */
export const blankLinearTexture = (): THREE.DataTexture => {
  if (!blankLinear) {
    blankLinear = new THREE.DataTexture(new Uint8Array([0, 128, 128, 255]), 1, 1);
    blankLinear.minFilter = THREE.LinearFilter;
    blankLinear.magFilter = THREE.LinearFilter;
    blankLinear.needsUpdate = true;
  }
  return blankLinear;
};

/** A blend that leaves the target as it was (source x 0 + destination x 1) */
const KEEP_TARGET = (() => {
  const b = new THREE.BlendMode(THREE.CustomBlending);
  b.blendSrc = THREE.ZeroFactor;
  b.blendDst = THREE.OneFactor;
  return b;
})();
const keepers = new WeakMap<object, THREE.MRTNode>();

/**
 * For a see-through effect drawn into a pass with more outputs than its colour (Ultra's MRT: the TRAA's velocity, the
 * wet reflections' mirror share), an MRT that leaves those outputs as the surfaces behind wrote them. Those outputs
 * take no blending, so a puff or a glow quad overwrote them over its whole footprint, and the TRAA's
 * reprojection and the wet reflections showed each one as a rectangle (a hole in the reflections, a smear of history)
 */
function keepSideOutputs(current: THREE.MRTNode): THREE.MRTNode {
  let keep = keepers.get(current);
  if (!keep) {
    keep = TSL.mrt({}) as unknown as THREE.MRTNode;
    for (const name of Object.keys((current as unknown as { outputNodes: Record<string, unknown> }).outputNodes)) {
      if (name !== "output") keep.setBlendMode(name, KEEP_TARGET);
    }
    keepers.set(current, keep);
  }
  return keep;
}

export function nodeMaterial<M extends THREE.NodeMaterial>(material: M, name: string, params: THREE.MaterialParameters): M {
  material.name = name;
  // A ShaderMaterial has no fog unless asked for; a node material has it by default
  material.fog = false;
  material.setValues(params as Parameters<M["setValues"]>[0]);
  // Ultra's TRAA draws a velocity target beside the scene's colour (MRT). Three then adds each instance's previous
  // matrix as four more vertex inputs, which takes the instanced puffs past WebGPU's 16: the effects' own motion needs
  // no reprojecting (soft, see-through). And a `fragmentNode` writes the colour target alone: under MRT it becomes the
  // `outputNode`, which three routes into the colour output and fills the others
  const setup = material.setup.bind(material);
  material.setup = (builder: THREE.NodeBuilder) => {
    (builder as unknown as { needsPreviousData(): boolean }).needsPreviousData = () => false;
    // (set per build: with no MRT a material's own `mrtNode` would be all it draws)
    const current = builder.renderer.getMRT() as THREE.MRTNode | null;
    material.mrtNode = current && material.transparent ? keepSideOutputs(current) : null;
    if (material.fragmentNode && builder.renderer.getMRT()) {
      material.outputNode = material.fragmentNode;
      material.fragmentNode = null;
    }
    return setup(builder);
  };
  return material;
}

/**
 * A headlight's light on a drop or mist at p, seen from the camera along `view` (rain-fx.ts / tyre-spray.ts
 * beamLight): inside the beam's cone, fading with distance, `facing` weighting how it scatters towards the eye
 */
function beamLight(p: N, view: N, pos: N, dir: N, cone0: number, cone1: number, facing: (viewDotDir: N) => N): N {
  const d = p.sub(pos.xyz);
  const dist = length(d);
  const on = pos.w.greaterThan(0.0).and(dist.lessThanEqual(pos.w)).and(dist.greaterThanEqual(0.05));
  const cone = smoothstep(cone0, cone1, dot(d.div(max(dist, 0.05)), dir.xyz));
  const fall = float(1.0).sub(dist.div(max(pos.w, 1e-4)));
  const light = vec3(1.0, 0.96, 0.88).mul(dir.w.mul(cone).mul(fall).mul(fall).mul(facing(dot(view, dir.xyz))));
  return select(on, light, vec3(0.0));
}

export function beamsSum(p: N, view: N, u: FxUniforms, cone0: number, cone1: number, facing: (viewDotDir: N) => N): N {
  const posArr = u.uBeamPos.value as THREE.Vector4[];
  const pos = uniformArray(posArr, "vec4") as N;
  const dir = uniformArray(u.uBeamDir.value as THREE.Vector4[], "vec4") as N;
  let sum: N = vec3(0.0);
  for (let i = 0; i < posArr.length; i++) sum = sum.add(beamLight(p, view, pos.element(i), dir.element(i), cone0, cone1, facing));
  return sum;
}

/**
 * The street lamps' light on a drop at p (rain-fx.ts RainLight.lamps): each lamp's spot light, over the distance
 * squared (no nearer than 2 m: a drop brushing the head would flash white) and inside its cone only, so a lamp lights
 * the rain falling through its beam and the streaks between the lamps stay dark
 */
export function streakLamps(p: N, u: FxUniforms, count: N): N {
  const posArr = u.uStreakLampPos.value as THREE.Vector4[];
  const pos = uniformArray(posArr, "vec4") as N;
  const col = uniformArray(u.uStreakLampCol.value as THREE.Vector3[], "vec3") as N;
  const dir = uniformArray(u.uStreakLampDir.value as THREE.Vector4[], "vec4") as N;
  let sum: N = vec3(0.0);
  for (let i = 0; i < posArr.length; i++) {
    const head = pos.element(i);
    const aim = dir.element(i);
    const d = p.sub(head.xyz);
    const d2 = dot(d, d);
    const cone = smoothstep(head.w, aim.w, dot(d.div(sqrt(max(d2, 1e-4))), aim.xyz));
    const on = float(i).lessThan(count).select(float(1.0), float(0.0));
    sum = sum.add(col.element(i).mul(cone.mul(on).div(max(d2, 4.0))));
  }
  return sum.mul(LAMP_DROP_SHARE);
}

/** The lamps' light at p: the nearby lamps' own (streakLamps) when the frame has them, else `lamp` (the camera's pool) */
export function localLamps(p: N, u: FxUniforms, lamp: N): N {
  if (!u.uStreakLampCount) return lamp;
  const count = ref(u, "uStreakLampCount", "float");
  return count.greaterThan(0.5).select(streakLamps(p, u, count), lamp);
}

/** The camera's right and up in the world: a camera-facing quad's corner in the world, from its view-space offset */
const cameraRight = (): N => (cameraWorldMatrix as N).element(0).xyz;
const cameraUp = (): N => (cameraWorldMatrix as N).element(1).xyz;

// ---------------------------------------------------------------------------------------------------------------------
// Rain streaks (rain-fx.ts VERT / FRAG)

/**
 * The streaks under Ultra's TRAA (rain-fx.ts setTemporalAA): a streak crosses a pixel in one frame, and the resolve's
 * history (variance-clipped to a neighbourhood the thin streak barely moves) keeps most of the pixel as it was. Drawn
 * this much wider and stronger (the opacity capped at 1, which heavy rain reaches), they come out about as dense and
 * bright as WebGL High's by day (tuned side by side in heavy rain at RISE and at night at Monaco: at speed the TRAA
 * keeps more of the frame, and a stronger gain overshot there; wider still the streaks read as rods). At night the
 * gain eases to the night pair: lit only near the lamps and the beams, the day's gain drew the near streaks as a
 * bright curtain against WebGL High's
 */
const RAIN_TAA = { width: 1.9, opacity: 3.1, nightWidth: 1.5, nightOpacity: 1.6 } as const;

/**
 * The share of a lamp's light a drop (or a spray puff) shows: at its full share the streaks round the heads, lit far
 * more than the ground under them, drew a bright curtain beside WebGL High's single pool value (provisional: tuned
 * parked and at speed under heavy load, frames not matched in speed)
 */
const LAMP_DROP_SHARE = 0.5;

function rain(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "RAIN_STREAKS", params);
  const uTime = ref(u, "uTime", "float");
  const uCamPos = ref(u, "uCamPos", "vec3");
  const uBox = ref(u, "uBox", "vec3");
  const uBoxFar = ref(u, "uBoxFar", "vec3");
  const uVel = ref(u, "uVel", "vec3");
  const uWindXZ = ref(u, "uWindXZ", "vec2");
  const uLength = ref(u, "uLength", "float");
  const uPixelAngle = ref(u, "uPixelAngle", "float");
  const uAmbient = ref(u, "uAmbient", "color");
  const uLamp = ref(u, "uLamp", "color");
  const uSunDir = ref(u, "uSunDir", "vec3");
  const uSunColor = ref(u, "uSunColor", "color");
  const uBeamScale = ref(u, "uBeamScale", "float");
  // 0 by day, 1 at night (rain-fx.ts sets the beams' scale from the sky's brightness: 0.15 in daylight, 1 in the dark)
  const taaNight = clamp(uBeamScale.sub(0.15).div(0.85), 0.0, 1.0);
  const uOpacity = ref(u, "uOpacity", "float");
  const uTaa = ref(u, "uTaa", "float");
  const uCockpitEnabled = ref(u, "uCockpitEnabled", "float");
  const uCockpitInv = ref(u, "uCockpitInvMatrix", "mat4");
  const uCockpitMin = ref(u, "uCockpitMin", "vec3");
  const uCockpitMax = ref(u, "uCockpitMax", "vec3");
  const uCockpitWindscreen = ref(u, "uCockpitWindscreen", "vec4");
  const fallMs = (u.uFallMs?.value as number | undefined) ?? 9;

  const vAlpha = varyingProperty("float", "vRainAlpha") as N;
  const vQuad = varyingProperty("vec2", "vRainQuad") as N;
  const vColor = varyingProperty("vec3", "vRainColor") as N;

  m.positionNode = Fn(() => {
    const seed = attribute("aSeed", "vec4") as N;
    const far = seed.w.greaterThan(0.5);
    const box = vec3(select(far, uBoxFar, uBox)).toVar();
    const fallSpeed = float(fallMs).mul(float(0.85).add(seed.x.mul(0.3))).toVar();
    // Wrapped through a box round the camera, so the box follows it without the streaks moving with it
    const hy = mod(seed.y.mul(box.y).sub(uTime.mul(fallSpeed)), box.y).add(uCamPos.y.sub(box.y.mul(0.5)));
    const hxz0 = seed.xz.mul(box.xz).add(uWindXZ.mul(uTime.mul(0.35)));
    const hxz = mod(hxz0.sub(uCamPos.xz).add(box.xz.mul(0.5)), box.xz).sub(box.xz.mul(0.5)).add(uCamPos.xz);
    const head = vec3(hxz.x, hy, hxz.y).toVar();
    // Along the drop's velocity (wind included) relative to the camera
    const rel = vec3(uWindXZ.x, fallSpeed.negate(), uWindXZ.y).sub(uVel);
    const speed = max(length(rel), 0.001).toVar();
    const dir = rel.div(speed).toVar();
    const tail = head.add(dir.mul(uLength.mul(clamp(speed.div(20.0), 0.6, 3.0)))).toVar();
    const reach = float(select(far, uBoxFar.x, uBox.x)).mul(0.5).toVar();
    const midDist = length(head.add(tail).mul(0.5).sub(uCamPos));

    // A streak not drawn collapses to a point (no area, no pixels)
    const out = vec3(head).toVar();
    vAlpha.assign(0.0);
    vQuad.assign(vec2(0.0));
    vColor.assign(vec3(0.0));

    If(midDist.lessThanEqual(reach.add(1.5)), () => {
      const t0 = float(0.0).toVar();
      const t1 = float(1.0).toVar();
      const keep = float(1.0).toVar();
      // Clipped against the closed cockpit's cabin and windscreen (clipRainStreakAgainstCockpit)
      If(uCockpitEnabled.greaterThan(0.5), () => {
        const lHead = uCockpitInv.mul(vec4(head, 1.0)).xyz.toVar();
        const lDir = uCockpitInv.mul(vec4(tail, 1.0)).xyz.sub(lHead).toVar();
        const tEnter = float(0.0).toVar();
        const tExit = float(1.0).toVar();
        const hit = float(1.0).toVar();
        for (const c of ["x", "y", "z"] as const) {
          const o = lHead[c];
          const d = lDir[c];
          const mn = uCockpitMin[c];
          const mx = uCockpitMax[c];
          If(abs(d).lessThan(1e-6), () => {
            If(o.lessThan(mn).or(o.greaterThan(mx)), () => {
              hit.assign(0.0);
            });
          }).Else(() => {
            const invD = float(1.0).div(d);
            const ta = mn.sub(o).mul(invD);
            const tb = mx.sub(o).mul(invD);
            tEnter.assign(max(tEnter, min(ta, tb)));
            tExit.assign(min(tExit, max(ta, tb)));
          });
        }
        If(hit.greaterThan(0.5), () => {
          const denom = dot(uCockpitWindscreen.xyz, lDir).toVar();
          const numer = uCockpitWindscreen.w.sub(dot(uCockpitWindscreen.xyz, lHead)).toVar();
          If(abs(denom).lessThan(1e-6), () => {
            If(numer.lessThan(0.0), () => {
              hit.assign(0.0);
            });
          })
            .ElseIf(denom.greaterThan(0.0), () => {
              tExit.assign(min(tExit, numer.div(denom)));
            })
            .Else(() => {
              tEnter.assign(max(tEnter, numer.div(denom)));
            });
        });
        If(hit.greaterThan(0.5).and(tEnter.lessThan(tExit)), () => {
          const pre = tEnter;
          const post = float(1.0).sub(tExit);
          If(pre.lessThanEqual(0.02).and(post.lessThanEqual(0.02)), () => {
            keep.assign(0.0);
          })
            .ElseIf(pre.greaterThanEqual(post), () => {
              t1.assign(tEnter);
            })
            .Else(() => {
              t0.assign(tExit);
            });
        });
      });

      If(keep.greaterThan(0.5), () => {
        // Along the visible span (position.y 0 head .. 1 tail), across it facing the camera
        const p = mix(mix(head, tail, t0), mix(head, tail, t1), positionGeometry.y).toVar();
        const toCam = uCamPos.sub(p).toVar();
        const dist = max(length(toCam), 0.05).toVar();
        const side0 = cross(dir, toCam.div(dist)).toVar();
        const sideLen = length(side0);
        const side = select(sideLen.greaterThan(1e-4), side0.div(max(sideLen, 1e-4)), vec3(1.0, 0.0, 0.0));
        // A drop is about 1.5 mm across; drawn no thinner than about a pixel (far ones a little more), fainter to match
        const halfTrue = float(0.0008);
        const halfWidth = max(halfTrue, dist.mul(uPixelAngle).mul(select(far, float(0.9), float(0.6)))).toVar();
        // Under the TRAA a little wider (RAIN_TAA): the faintness the width brings is still the unwidened one's
        const drawnWidth = max(halfTrue, halfWidth.mul(uTaa.mul(mix(float(RAIN_TAA.width), float(RAIN_TAA.nightWidth), taaNight).sub(1)).add(1)));
        out.assign(p.add(side.mul(positionGeometry.x.mul(drawnWidth))));
        vQuad.assign(positionGeometry.xy);
        const fade = smoothstep(0.6, 2.0, dist)
          .mul(float(1.0).sub(smoothstep(reach.mul(0.7), reach, dist)))
          .mul(select(far, smoothstep(uBox.x.mul(0.35), uBox.x.mul(0.5), dist), float(1.0)));
        const thin = clamp(halfTrue.div(halfWidth), select(far, float(0.25), float(0.45)), 1.0);
        vAlpha.assign(fade.mul(thin));
        // Lit where it falls
        const view = toCam.negate().div(dist);
        // The street lamps light the drops round them (RainLight.lamps), not every streak by the camera's pool
        const lamps = localLamps(p, u, uLamp);
        const light = uAmbient.add(lamps).add(uSunColor.mul(pow(max(dot(view, uSunDir), 0.0), 6.0)));
        const beams = beamsSum(p, view, u, 0.82, 0.96, (vd) => float(0.45).add(pow(max(vd, 0.0), 4.0).mul(1.6)));
        vColor.assign(light.add(beams.mul(uBeamScale)));
      });
    });
    return out;
  })();

  // Soft across the streak, a rounded bright head and a feathered tail
  const across = exp(vQuad.x.mul(vQuad.x).mul(-3.5));
  const along = smoothstep(0.0, 0.12, vQuad.y).mul(float(1.0).sub(smoothstep(0.25, 1.0, vQuad.y).mul(0.65)));
  m.colorNode = vColor;
  const taaGain = uTaa.mul(mix(float(RAIN_TAA.opacity), float(RAIN_TAA.nightOpacity), taaNight).sub(1)).add(1);
  m.opacityNode = min(uOpacity.mul(taaGain), 1.0).mul(vAlpha).mul(across).mul(along);
  m.alphaTest = 0.003;
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------
// The cars' spray (tyre-spray.ts VERT / FRAG)

function spray(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "TYRE_SPRAY", params);
  const uAmbient = ref(u, "uAmbient", "color");
  const uLamp = ref(u, "uLamp", "color");
  const uSunDir = ref(u, "uSunDir", "vec3");
  const uSunColor = ref(u, "uSunColor", "color");
  const uBeamScale = ref(u, "uBeamScale", "float");
  const uMist = ref(u, "uMist", "color");
  const uGlow = ref(u, "uGlow", "color");
  const uDetail = ref(u, "uDetail", "float");
  const noise = texture(u.uNoise.value as THREE.Texture) as N;

  const vAlpha = varyingProperty("float", "vSprayAlpha") as N;
  const vColor = varyingProperty("vec3", "vSprayColor") as N;
  const vHeight = varyingProperty("float", "vSprayHeight") as N;
  const vSize = varyingProperty("float", "vSpraySize") as N;
  const vSeed = varyingProperty("float", "vSpraySeed") as N;

  m.positionNode = Fn(() => {
    const center = attribute("aCenter", "vec4") as N; // world position, size (m)
    const puff = attribute("aPuff", "vec4") as N; // opacity, spin, the road's height under it, rear-lamp glow
    const c = cos(puff.y);
    const s = sin(puff.y);
    const q = positionGeometry.xy as N;
    const off = vec2(c.mul(q.x).sub(s.mul(q.y)), s.mul(q.x).add(c.mul(q.y))).mul(center.w).toVar();
    // The view-space offset turned into the world (the spray's mesh sits at the world's origin)
    const world = center.xyz.add(cameraRight().mul(off.x)).add(cameraUp().mul(off.y)).toVar();
    vHeight.assign(world.y.sub(puff.z));
    vSize.assign(center.w);
    vSeed.assign(puff.y);
    // Never a puff across the lens
    const viewZ = (cameraViewMatrix as N).mul(vec4(center.xyz, 1.0)).z;
    vAlpha.assign(puff.x.mul(smoothstep(0.4, 1.8, viewZ.negate())));
    // Lit where it hangs: the sky, a street lamp, the sun through thin cloud (mostly looking towards it), the beams
    const view = normalize(center.xyz.sub(cameraPosition));
    const lamps = localLamps(center.xyz, u, uLamp);
    const light = uAmbient.add(lamps).add(uSunColor.mul(float(0.2).add(pow(max(dot(view, uSunDir), 0.0), 5.0).mul(1.6))));
    const beams = beamsSum(center.xyz, view, u, 0.8, 0.95, (vd) => float(0.3).add(pow(max(vd.negate(), 0.0), 4.0).mul(1.7)));
    vColor.assign(light.add(beams.mul(uBeamScale)).mul(uMist).add(uGlow.mul(puff.w)));
    return world;
  })();

  const q = uv().sub(0.5);
  const r = length(q).mul(2.0);
  const body = max(float(1.0).sub(r.mul(r)), 0.0);
  // Wisps: the noise drifts through the puff as it turns
  const drift = vec2(sin(vSeed), cos(vSeed)).mul(0.37);
  const wisp1 = noise.sample(q.mul(0.8).add(drift)).r;
  const wisp2 = noise.sample(q.mul(2.1).sub(drift.yx)).r;
  const wisp = select(uDetail.greaterThan(0.5), wisp1.mul(0.6).add(wisp2.mul(0.4)), wisp1);
  // Thins out towards the road instead of being cut off by it
  const a = body
    .mul(sqrt(body))
    .mul(float(0.3).add(wisp.mul(0.95)))
    .mul(vAlpha)
    .mul(smoothstep(0.0, float(0.2).add(vSize.mul(0.3)), vHeight));
  m.colorNode = vColor;
  m.opacityNode = select(r.lessThan(1.0), a, float(0.0));
  m.alphaTest = 0.003;
  // Faded with the scene's fog, as the GLSL's fog chunks do
  m.fog = (params as { fog?: boolean }).fog !== false;
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------
// Headlight cones (headlight-cones.ts VERT / FRAG)

function cones(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "HEADLIGHT_CONES", params);
  const uColor = ref(u, "uColor", "color");
  const cone = attribute("aCone", "vec2") as N; // strength, the road's height under the lamp
  // As the GLSL: the normal through the instance's matrix as it is (not its inverse transpose), which leans a long thin
  // cone's normals along it and sets how its silhouette softens
  const instance = referenceAttribute("instanceMatrix", "mat4") as N;
  const n = normalize(instance.mul(vec4(normalGeometry, 0.0)).xyz);
  const toCam = cameraPosition.sub(positionWorld);
  const dist = length(toCam);
  const vFacing = varying(abs(dot(n, toCam.div(max(dist, 1e-4)))), "vConeFacing") as N;
  const vNear = varying(smoothstep(1.0, 4.0, dist), "vConeNear") as N;
  const vHeight = varying(positionWorld.y.sub(cone.y), "vConeHeight") as N;
  const vAlong = varying(positionGeometry.z, "vConeAlong") as N;
  const vStrength = varying(cone.x, "vConeStrength") as N;

  // Bright near the lamp (but not a point at it), fading out along the beam; soft at the cone's silhouette
  const along = smoothstep(0.0, 0.06, vAlong).mul(pow(float(1.0).sub(vAlong), 2.0));
  const body = pow(vFacing, 1.4);
  const a = vStrength.mul(along).mul(body).mul(vNear).mul(smoothstep(0.0, 0.5, vHeight));
  // Added light: the fog takes it away with distance rather than tinting it
  const fade = Fn((builder: { scene?: THREE.Scene | null }) => {
    const fog = builder.scene?.fog;
    if (!fog) return float(1.0);
    const depth = positionView.z.negate();
    if ((fog as THREE.FogExp2).isFogExp2) {
      const density = reference("density", "float", fog) as N;
      return exp(density.mul(density).mul(depth).mul(depth).negate());
    }
    return float(1.0).sub(smoothstep(reference("near", "float", fog), reference("far", "float", fog), depth));
  })() as N;
  m.colorNode = uColor.mul(max(a, 0.0)).mul(fade);
  m.opacityNode = float(1.0);
  m.fog = false;
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tyre smoke, dust and the player's spray puffs (sim/visual-fx.ts PUFF_VERT / PUFF_FRAG)

/** The GLSL's hash and value noise */
export const hash = (p: N): N => {
  const p30 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const p3 = p30.add(dot(p30, p30.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
};
const valueNoise = (p: N): N => {
  const i = floor(p);
  const f0 = fract(p);
  const f = f0.mul(f0).mul(float(3.0).sub(f0.mul(2.0)));
  return mix(mix(hash(i), hash(i.add(vec2(1.0, 0.0))), f.x), mix(hash(i.add(vec2(0.0, 1.0))), hash(i.add(vec2(1.0, 1.0))), f.x), f.y);
};

function puff(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = nodeMaterial(new THREE.MeshBasicNodeMaterial(), "TYRE_SMOKE", params);
  const uLight = ref(u, "uLight", "float");
  const vAlpha = varyingProperty("float", "vPuffAlpha") as N;

  m.positionNode = Fn(() => {
    // The puffs' group sits at the world's origin: the instance's centre and scale, and a camera-facing quad round it
    const instance = referenceAttribute("instanceMatrix", "mat4") as N;
    const center = instance.element(3).xyz.toVar();
    const scale = length(instance.element(0).xyz);
    const spin = (attribute("aPuff", "vec2") as N).y;
    const c = cos(spin);
    const s = sin(spin);
    const q = positionGeometry.xy as N;
    const off = vec2(c.mul(q.x).sub(s.mul(q.y)), s.mul(q.x).add(c.mul(q.y))).mul(scale).toVar();
    const viewZ = (modelViewMatrix as N).mul(vec4(center, 1.0)).z;
    vAlpha.assign((attribute("aPuff", "vec2") as N).x.mul(smoothstep(0.9, 3.5, viewZ.negate())));
    return center.add(cameraRight().mul(off.x)).add(cameraUp().mul(off.y));
  })();

  m.opacityNode = Fn(() => {
    const q = uv().sub(0.5).toVar();
    const r = length(q).mul(2.0).toVar();
    const body = float(1.0).sub(smoothstep(0.15, 1.0, r));
    const wisp = valueNoise(q.mul(5.0).add(3.1)).mul(0.55).add(valueNoise(q.mul(11.0).sub(1.7)).mul(0.45));
    const a = body.mul(body).mul(float(0.45).add(wisp.mul(0.75))).mul(vAlpha);
    return select(r.lessThan(1.0), a, float(0.0));
  })();
  // Times the instance colour (three multiplies a node material's colour by it)
  m.colorNode = vec3(uLight);
  m.alphaTest = 0.003;
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------
// The water on the glass (windscreen-water.ts)

/**
 * The water maps are drawn straight in clip space. three reads a render target's texture from its top-left on both
 * backends, so the drops are drawn upside down here: the map's v then runs up the glass as it does on WebGL, and every
 * reader samples it at the same coordinates as the GLSL
 */
export const flipToTexture = (ndc: N): N => vec4(ndc.x, ndc.y.negate(), 0.0, 1.0);

/**
 * Writes one drop: height, slope, and the depth that keeps the highest water (WATER_OUT). The depth is written from
 * the fragment's own code: set as the material's depth node here, inside its fragment's build, it was missing from the
 * first build (three sets the depth up before the fragment) and came in with the next one, another pipeline that
 * worked the drop's height out twice
 */
export function writeWater(_m: THREE.NodeMaterial, u: FxUniforms, h: N, slope: N): N {
  const reversed = ref(u, "uReversed", "float");
  depth.assign(select(reversed.greaterThan(0.5), h, float(1.0).sub(h)));
  const range = (u.uSlopeRange?.value as number | undefined) ?? 2.4;
  return vec4(h, clamp(slope.div(range).add(0.5), 0.0, 1.0), 1.0);
}

function drop(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  // The flip above mirrors the quads' winding: both faces are drawn
  const m = nodeMaterial(new THREE.NodeMaterial(), "WATER_DROP", { ...params, side: THREE.DoubleSide });
  const uExtent = ref(u, "uExtent", "vec2");
  const uRMax = ref(u, "uRMax", "float");
  const uSoft = ref(u, "uSoft", "float");
  const aDrop = attribute("aDrop", "vec4") as N; // x, y (m), radius (m), wobble seed
  const aStretch = attribute("aStretch", "vec2") as N; // run direction × elongation
  const k = length(aStretch);
  const dirV = select(k.greaterThan(1e-4), aStretch.div(max(k, 1e-4)), vec2(0.0, 1.0));
  const sideV = vec2(dirV.y, dirV.x.negate());
  const q = positionGeometry.xy as N;
  const alongV = select(q.y.greaterThan(0.0), q.y, q.y.mul(float(1.0).add(k.mul(1.85))));
  const p = aDrop.xy.add(sideV.mul(q.x).add(dirV.mul(alongV)).mul(aDrop.z.mul(1.12)));
  m.vertexNode = flipToTexture(p.div(uExtent).mul(2.0).sub(1.0));
  const vLocal = varying(vec2(q.x, alongV).mul(1.12), "vDropLocal") as N;
  const vTail = varying(float(1.0).add(k.mul(1.85)), "vDropTail") as N;
  const vHeight = varying(aDrop.z.div(uRMax), "vDropHeight") as N;
  const vDir = varying(dirV, "vDropDir") as N;
  const vSeed = varying(aDrop.w.mul(12.566), "vDropSeed") as N;

  m.fragmentNode = Fn(() => {
    // A round cap in front, drawn out into a sleek tapering tail behind a running drop
    const tail = vLocal.y.lessThan(0.0);
    const sa = select(tail, vTail, float(1.0));
    const sb = select(tail, float(1.0).div(float(1.0).add(vLocal.y.negate().div(vTail).mul(0.72))), float(1.0));
    const a = vLocal.y.div(sa).toVar();
    const b = vLocal.x.div(sb).toVar();
    const ang = TSL.atan(b, a);
    const wobbleAmt = float(1.0).div(vTail);
    const lobe = float(1.0).add(cos(ang.mul(2.0).add(vSeed)).mul(0.065).add(sin(ang.mul(3.0).sub(vSeed.mul(1.7))).mul(0.045)).mul(wobbleAmt));
    const d2 = a.mul(a).add(b.mul(b)).div(lobe.mul(lobe)).toVar();
    Discard(d2.greaterThanEqual(1.0));
    const hard = float(1.0).sub(d2);
    const dome = sqrt(max(float(0.0), hard));
    const edgeAA = smoothstep(float(1.0), float(0.86), d2);
    const h = vHeight.mul(0.76).mul(mix(dome.mul(edgeAA), hard.mul(hard), uSoft));
    const invDome = float(1.0).div(sqrt(max(float(0.16), hard)));
    const slopeGain = mix(invDome.mul(-0.78), hard.mul(-2.4), uSoft);
    const local = vec2(b.div(sb), a.div(sa)).mul(slopeGain);
    const side = vec2(vDir.y, vDir.x.negate());
    return writeWater(m, u, h, side.mul(local.x).add(vDir.mul(local.y)));
  })();
  return m;
}

/** The GLSL's hash12 */
const hash12 = hash;

function micro(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = nodeMaterial(new THREE.NodeMaterial(), "WATER_MICRO", params);
  const uExtent = ref(u, "uExtent", "vec2");
  const uRMax = ref(u, "uRMax", "float");
  const wet = liveTexture(u, "uWet", blankTexture());
  const uWetSize = ref(u, "uWetSize", "vec2");
  m.vertexNode = vec4((positionGeometry as N).xy, 0.0, 1.0);

  // Height (x) and slope (yz) of the cell's bead at p, or zero
  const bead = (p: N, cellM: number, salt: number, share: number): N => {
    const cell = floor(p.div(cellM)).toVar();
    // The generation and the bead's size from the wetness texel holding the cell's middle, read at its own middle
    const at = floor(cell.add(0.5).mul(cellM).div(uExtent).mul(uWetSize)).add(0.5);
    const wg = wet.sample(at.div(uWetSize)).rg.toVar();
    const gen = floor(wg.y.mul(255.0).add(0.5));
    const seed = cell.add(vec2(gen.mul(17.13).add(salt), gen.mul(31.71).sub(salt))).toVar();
    const r = float(cellM).mul(float(0.16).add(hash12(seed.add(7.7)).mul(0.22))).mul(float(0.7).add(wg.x.mul(0.3))).toVar();
    const jitter = vec2(hash12(seed.add(3.1)), hash12(seed.add(11.3))).sub(0.5);
    const c = cell.add(0.5).add(jitter.mul(float(1.0).sub(r.mul(2.0).div(cellM)))).mul(cellM).toVar();
    // Formed or not by the wetness where it sits, filtered between cells (no 12 mm staircase at a wiped arc's edge)
    const present = hash12(seed).lessThanEqual(wet.sample(c.div(uExtent)).x.mul(share));
    const d = p.sub(c).div(r).toVar();
    const d2 = dot(d, d).toVar();
    const dome = sqrt(max(float(0.0), float(1.0).sub(d2)));
    const invDome = float(1.0).div(sqrt(max(float(0.18), float(1.0).sub(d2))));
    return select(
      present.and(d2.lessThan(1.0)),
      vec3(r.div(uRMax).mul(0.72).mul(dome).mul(smoothstep(float(1.0), float(0.84), d2)), d.mul(invDome.mul(-0.76))),
      vec3(0.0)
    );
  };

  m.fragmentNode = Fn(() => {
    // The texel's place on the glass: render targets are read from the top-left, so this is the map's v (flipToTexture)
    const p = screenUV.mul(uExtent).toVar();
    // Two well-spaced pearl grids so clear glass shows between crisp beads instead of sandy static
    const a = bead(p, 0.016, 0.0, 0.36).toVar();
    const b = bead(p.add(0.0063), 0.028, 51.7, 0.28).toVar();
    const w = select(a.x.greaterThanEqual(b.x), a, b).toVar();
    Discard(w.x.lessThanEqual(0.0));
    return writeWater(m, u, w.x, w.yz);
  })();
  return m;
}

/**
 * The frame the water refracts: one viewport texture every water material shares, so three copies the frame once per
 * render, just before the first water mesh draws (they draw last): the scene without the water in it. Copied only for
 * a frame being drawn, from the target it is drawn into (viewport-copy.ts)
 */
let frameUnderWater: N = null;
const sceneUnderWater = (): N => (frameUnderWater ??= copiedWhenDrawn(viewportTexture(screenUV, null, new THREE.FramebufferTexture(1, 1)) as N));

/**
 * The water drawn in the scene pass itself, never in Ultra's OIT pass (which takes every see-through surface with normal
 * blending): there the drops and the blade were blended order-independently (faint, the blade broken into dots) and
 * the frame copy they refract was the OIT pass's sums. Custom blending, the same sums as normal blending
 */
function outsideOit<M extends THREE.Material>(m: M): M {
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.SrcAlphaFactor;
  m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.blendSrcAlpha = THREE.OneFactor;
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  return m;
}

/** WATER_SHADE: refraction through a drop from the water map's height and slope */
function waterShade(u: FxUniforms) {
  const water = liveTexture(u, "uWater", blankTexture());
  const scene = sceneUnderWater();
  const uRefract = ref(u, "uRefract", "float");
  const uSky = ref(u, "uSky", "color");
  const range = (u.uSlopeRange?.value as number | undefined) ?? 2.4;
  // keepOnGlass (windscreen-water.ts): the view through a drop kept on the windscreen, never the cabin round it
  const toScreen = ref(u, "uMapToScreen", "vec4");
  const toMap = ref(u, "uScreenToMap", "vec4");
  const keepOn = ref(u, "uKeepOnGlass", "float");
  const keepOnGlass = (off: N, mapAt: N): N => {
    const m = clamp(mapAt.add(toMap.xy.mul(off.x)).add(toMap.zw.mul(off.y)), vec2(0.04, 0.0), vec2(0.96, 0.85));
    const dm = m.sub(mapAt);
    return select(keepOn.greaterThan(0.5), toScreen.xy.mul(dm.x).add(toScreen.zw.mul(dm.y)), off);
  };
  // Height (x), slope across (y) and up (z) the glass at a map coordinate
  const waterAt = (at: N): N => {
    const t = water.sample(at);
    return vec3(t.r, t.gb.sub(0.5).mul(range));
  };
  /**
   * The scene through a drop: an inverted, shrunken view (rays through the rim bend most), darker at the rim, and the
   * sky's light gathered at its lower edge. Offsets are worked out with y up the screen, as the GLSL's, and turned over
   * for the frame copy, which is read from its top-left like every render target here
   */
  const shadeDrop = (w: N, dirU: N, dirV: N, edge0: number, edge1: number, lookDown: N, mapAt: N = vec2(0.5)): N => {
    const nT = normalize(vec3(w.y.negate(), w.z.negate(), 1.0)).toVar();
    // Convex-lens inverted refraction: bigger drops bend a wide miniature view of the sky and road
    const off = dirU.mul(nT.x.negate()).add(dirV.mul(nT.y.negate())).mul(uRefract).mul(clamp(w.x.mul(2.8), 0.45, 1.0)).toVar();
    // The frame copy holds the cabin too: low on the glass, looking far down the view would find the dash, not the road
    const kept = keepOnGlass(vec2(off.x, select(off.y.lessThan(0.0), off.y.mul(lookDown), off.y)), mapAt).toVar();
    const seenAt = clamp(vec2(screenUV.x.add(kept.x), screenUV.y.sub(kept.y)), vec2(0.001), vec2(0.999));
    const seen = scene.sample(seenAt).rgb;
    // The light from higher up the view (the sky by day, streetlights at night), focused into the lower belly of the lens
    const up = keepOnGlass(dirV.mul(uRefract.mul(1.6)), mapAt);
    const above = scene.sample(clamp(vec2(screenUV.x.add(up.x), screenUV.y.sub(up.y)), vec2(0.001), vec2(0.999))).rgb;
    const slope = clamp(length(nT.xy), 0.0, 1.0);
    // Crisp dark meniscus only right along the outermost grazing contact ring (keeps interior clear and glassy)
    const rimDark = float(0.98).sub(smoothstep(0.62, 0.92, slope).mul(0.34));
    const col = seen.mul(rimDark);
    const lit = max(above, uSky.mul(1.35));
    // Luminous lower-rim internal caustic crescent + Fresnel sky rim + razor-sharp glossy upper-dome glint
    const caustic = pow(clamp(nT.y.negate().mul(1.18).add(0.12), 0.0, 1.0), 2.4).mul(smoothstep(0.18, 0.65, slope));
    const fresnel = pow(float(1.0).sub(clamp(nT.z, 0.0, 1.0)), 3.0);
    const L1 = normalize(vec3(0.22, 0.64, 0.74));
    const L2 = normalize(vec3(-0.35, 0.55, 0.76));
    const spec = pow(clamp(dot(nT, L1), 0.0, 1.0), 64.0).mul(1.35).add(pow(clamp(dot(nT, L2), 0.0, 1.0), 18.0).mul(0.2));
    const gathered = mix(col, lit, caustic.mul(0.54)).add(lit.mul(fresnel.mul(0.32).add(spec)));
    return vec4(gathered, smoothstep(edge0, edge1, w.x));
  };
  /** The frame copy at a screen place (y up, as the offsets are worked out) */
  const sceneAt = (at: N): N => scene.sample(clamp(vec2(at.x, float(1.0).sub(at.y)), vec2(0.001), vec2(0.999))).rgb;
  return { waterAt, shadeDrop, sceneAt };
}

/**
 * Ultra's glass extras (windscreen-water.ts `ultra` uniforms), over the drop's own shading `drop` (rgb, cover):
 * - focus blur: the eye looks through the glass at the road, so the drops are soft: the drop is shaded at four places
 *   round the pixel on the water map and averaged
 * - the lights' streaks at night: bright parts of the view above and below the pixel smeared along the glass's up
 *   (the way the water runs), where there is water
 * - mist creeping in from the glass's edges in the rain
 * - dirt (heaviest low on the glass) and bugs (splats with a smear up the glass), which the wiper clears where it sweeps
 * Returns the colour and cover (alpha) with the extras on, or the input with them off
 */
function glassExtras(u: FxUniforms, shade: ReturnType<typeof waterShade>, args: {
  drop: N; w: N; map: N; p: N; dirU: N; dirV: N; lookDown: N; bladeA: N; bladeB: N; shape: N;
}): { col: N; a: N; any: N } {
  const uUltra = ref(u, "uUltra", "float");
  const uNight = ref(u, "uNight", "float");
  const uMist = ref(u, "uMist", "float");
  const uDirt = ref(u, "uDirt", "float");
  const uBugs = ref(u, "uBugs", "float");
  const uArc = ref(u, "uWipeArc", "vec2");
  const uSky = ref(u, "uSky", "color");
  const { waterAt, shadeDrop, sceneAt } = shade;
  const { drop, map, p, dirU, dirV, lookDown } = args;
  // Gentle optical anti-aliasing blur (~0.5 mm on the glass) so drops stay crisp and jewel-like instead of smudged
  const texel = vec2(1.0 / 1536.0, 1.0 / 768.0).mul(0.65);
  let soft: N = drop;
  for (const [ox, oy] of [[1, 0.4], [-0.4, 1], [-1, -0.4], [0.4, -1]]) {
    const at = map.add(texel.mul(vec2(ox, oy)));
    soft = soft.add(shadeDrop(waterAt(at), dirU, dirV, 0.008, 0.045, lookDown, at));
  }
  soft = soft.div(5.0);
  const wet = max(soft.a, smoothstep(0.0, 0.015, args.w.x)).toVar();
  // The lights' streaks: the bright part of the view along the glass's up, either way, where there is water
  const here = screenUV.toVar();
  const hereUp = vec2(here.x, float(1.0).sub(here.y));
  let streak: N = vec3(0.0);
  for (let k = 1; k <= 6; k++) {
    const d = dirV.mul(0.012 * k);
    for (const sgn of [1, -1]) {
      // Clamped: a lamp's pixel can be past half float's range (Inf), which bloom would spread over the frame
      const c = min(max(sceneAt(hereUp.add(d.mul(sgn))), vec3(0.0)), vec3(24.0));
      const lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      streak = streak.add(c.mul(smoothstep(2.0, 6.0, lum)).mul(1.0 - k / 7.5));
    }
  }
  streak = min(streak.mul(uNight).mul(wet).mul(0.13), vec3(4.0));
  // Subtle edge mist so unwiped corners stay clear enough for plump refracting beads to pop
  const edge = min(min(map.x, float(1.0).sub(map.x)), min(map.y, float(1.0).sub(map.y)));
  const mistNoise = valueNoise(p.mul(18.0)).mul(0.35).add(0.65);
  const mist = uMist.mul(float(1.0).sub(smoothstep(0.0, 0.07, edge))).mul(mistNoise).mul(0.22).toVar();
  const behind = sceneAt(hereUp);
  const mistCol = behind.mul(0.75).add(uSky.mul(0.6)).add(behind.mul(0.1));
  // Where the blades sweep (their arc from park through the sweep): dirt and bugs there are mostly cleared
  const arcOf = (blade: N): N => {
    const rel = p.sub(blade.xy);
    const rho = length(rel);
    const ang0 = TSL.atan(rel.y, rel.x);
    const ang = select(ang0.lessThan(-Math.PI / 2), ang0.add(Math.PI * 2), ang0);
    const lo = min(uArc.x, uArc.x.add(uArc.y));
    const hi = max(uArc.x, uArc.x.add(uArc.y));
    const inside = rho.greaterThan(args.shape.x).and(rho.lessThan(args.shape.y)).and(ang.greaterThan(lo)).and(ang.lessThan(hi));
    return select(blade.w.greaterThan(0.5).and(inside), float(1.0), float(0.0));
  };
  const wiped = max(arcOf(args.bladeA), arcOf(args.bladeB));
  const keep = float(1.0).sub(wiped.mul(0.8));
  const dirtNoise = valueNoise(p.mul(22.0)).mul(0.6).add(valueNoise(p.mul(90.0)).mul(0.4));
  const dirt = uDirt.mul(float(1.0).sub(smoothstep(0.0, 0.5, map.y)).mul(0.7).add(0.3)).mul(smoothstep(0.25, 0.8, dirtNoise)).mul(keep).toVar();
  // Bugs: a splat per 3 cm cell for some cells, its body dark, a yellowish smear up the glass from it
  const cellM = 0.03;
  const cell = floor(p.div(cellM));
  const hb = hash(cell.add(17.3));
  const centre = cell.add(0.5).add(vec2(hash(cell.add(3.3)), hash(cell.add(9.1))).sub(0.5).mul(0.6)).mul(cellM);
  const rel = p.sub(centre);
  const rBug = float(0.0012).add(hash(cell.add(5.5)).mul(0.0016));
  const body = float(1.0).sub(smoothstep(rBug.mul(0.6), rBug, length(rel)));
  const smearAlong = rel.y.div(rBug.mul(5.0));
  const smear = float(1.0)
    .sub(smoothstep(rBug.mul(0.4), rBug.mul(0.9), abs(rel.x)))
    .mul(step(0.0, smearAlong))
    .mul(float(1.0).sub(smoothstep(0.3, 1.0, smearAlong)));
  const bugOn = step(hb, uBugs.mul(0.35)).mul(keep.mul(0.5).add(0.5));
  const bug = max(body, smear.mul(0.55)).mul(bugOn).toVar();
  const bugCol = mix(vec3(0.16, 0.14, 0.05), vec3(0.02, 0.018, 0.015), body);
  // Composed: the soft drop, the streaks, then the grime over it and the mist over all
  let col: N = soft.rgb.add(streak);
  let a: N = max(soft.a, min(length(streak), 1.0));
  const lit = behind.mul(0.35).add(uSky.mul(0.15));
  col = mix(col, vec3(0.13, 0.11, 0.08).mul(lit.add(0.25)), select(a.greaterThan(0.0), dirt.mul(0.6), float(1.0)));
  a = max(a, dirt.mul(0.55));
  col = mix(col, bugCol.mul(lit.add(0.4)), bug);
  a = max(a, bug.mul(0.9));
  col = mix(col, mistCol, mist);
  a = max(a, mist);
  const on = uUltra.greaterThan(0.5);
  return {
    col: select(on, col, drop.rgb),
    a: select(on, a, drop.a),
    any: on.and(max(max(dirt, bug), max(mist, length(streak))).greaterThan(0.01)),
  };
}

function glass(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = outsideOit(nodeMaterial(new THREE.NodeMaterial(), "WATER_GLASS", params));
  const M = ref(u, "uMeshToChassis", "mat4");
  const uOrigin = ref(u, "uOrigin", "vec3");
  const uAxisU = ref(u, "uAxisU", "vec3");
  const uAxisV = ref(u, "uAxisV", "vec3");
  const uAxisN = ref(u, "uAxisN", "vec3");
  const uRect = ref(u, "uRect", "vec4");
  const uExtent = ref(u, "uExtent", "vec2");
  const uDirU = ref(u, "uDirU", "vec2");
  const uDirV = ref(u, "uDirV", "vec2");
  const uBladeA = ref(u, "uBladeA", "vec4");
  const uBladeB = ref(u, "uBladeB", "vec4");
  const shape = ref(u, "uBladeShape", "vec4");
  const uBladeColor = ref(u, "uBladeColor", "color");
  const uWipe = ref(u, "uWipe", "vec4");
  const uViewSky = ref(u, "uSky", "color");
  const shade = waterShade(u);
  const { waterAt, shadeDrop, sceneAt } = shade;

  const pc = M.mul(vec4(positionGeometry, 1.0)).xyz;
  const nc = normalize(M.mul(vec4(normalGeometry, 0.0)).xyz);
  const d = pc.sub(uOrigin);
  const vMap = varying(vec2(dot(d, uAxisU).sub(uRect.x).mul(uRect.z), dot(d, uAxisV).sub(uRect.y).mul(uRect.w)), "vGlassMap") as N;
  const vPlane = varying(dot(d, uAxisN), "vGlassPlane") as N;
  const vFacing = varying(abs(dot(nc, uAxisN)), "vGlassFacing") as N;

  const bladeCover = (blade: N, p: N, aa: N): N => {
    const dir = vec2(cos(blade.z), sin(blade.z));
    const rel = p.sub(blade.xy);
    const t = dot(rel, dir);
    const s = dir.x.mul(rel.y).sub(dir.y.mul(rel.x));
    // The rubber along the outer reach, and the arm from the pivot, a little behind the blade
    const rubber = float(1.0)
      .sub(smoothstep(shape.z.sub(aa), shape.z.add(aa), abs(s)))
      .mul(step(shape.x, t))
      .mul(step(t, shape.y));
    const armT = clamp(t.div(max(0.01, shape.y.mul(0.6))), 0.0, 1.0);
    const arm = float(1.0)
      .sub(smoothstep(shape.w.sub(aa), shape.w.add(aa), abs(s.add(shape.w.mul(1.6).mul(armT)))))
      .mul(step(0.0, t))
      .mul(step(t, shape.y.mul(0.6)));
    return select(blade.w.lessThan(0.5), float(0.0), max(rubber, arm));
  };
  // GLASS_FRAG bladeTrail: the rubber's thin film behind it this stroke, beading up again in a fraction of a second
  const bladeTrail = (blade: N, p: N): N => {
    const rel = p.sub(blade.xy);
    const rho = length(rel);
    const a0 = TSL.atan(rel.y, rel.x);
    const ang = select(a0.lessThan(-Math.PI / 2), a0.add(Math.PI * 2), a0);
    const stroke = uWipe.y.sub(uWipe.x);
    const behind = uWipe.y.sub(ang).mul(TSL.sign(stroke));
    const ageS = behind.div(max(uWipe.z, 0.05));
    const streak = fract(sin(floor(rho.mul(160.0)).mul(91.7)).mul(43758.5)).mul(0.45).add(0.55);
    const on = blade.w
      .greaterThan(0.5)
      .and(rho.greaterThanEqual(shape.x))
      .and(rho.lessThanEqual(shape.y))
      .and(behind.greaterThan(0.0))
      .and(behind.lessThanEqual(abs(stroke)));
    return select(on, exp(ageS.div(-0.2)).mul(streak), float(0.0));
  };

  // The film's own draw (GLASS_FRAG uFilmPass, set for good when the material is made): the film alone, a light graph
  // (no drop shading, no extras), where there is neither water nor blade
  if ((u.uFilmPass?.value as number | undefined) === 1) {
    m.fragmentNode = Fn(() => {
      const p = vMap.mul(uExtent).toVar();
      const aa = max(fwidth(p.x), fwidth(p.y)).mul(0.75).toVar();
      const blade = max(bladeCover(uBladeA, p, aa), bladeCover(uBladeB, p, aa));
      const w = waterAt(vMap);
      const trail = max(bladeTrail(uBladeA, p), bladeTrail(uBladeB, p)).toVar();
      const hereUp = vec2(screenUV.x, float(1.0).sub(screenUV.y));
      const film = sceneAt(hereUp.add(uDirV.mul(trail.mul(0.004)))).mul(0.96).add(uViewSky.mul(0.04));
      const outside = vMap.x.lessThan(0.0).or(vMap.y.lessThan(0.0)).or(vMap.x.greaterThan(1.0)).or(vMap.y.greaterThan(1.0));
      Discard(
        vFacing
          .lessThan(0.5)
          .or(abs(vPlane).greaterThan(0.16))
          .or(outside)
          .or(trail.lessThan(0.05))
          .or(w.x.greaterThanEqual(0.004))
          .or(blade.greaterThanEqual(0.01))
      );
      return vec4(film, trail.mul(0.28));
    })();
    return m;
  }

  m.fragmentNode = Fn(() => {
    // Derivatives and samples first, the one discard last (WGSL wants them in uniform control flow)
    const p = vMap.mul(uExtent).toVar();
    const aa = max(fwidth(p.x), fwidth(p.y)).mul(0.75).toVar();
    const blade = max(bladeCover(uBladeA, p, aa), bladeCover(uBladeB, p, aa)).toVar();
    const w = waterAt(vMap).toVar();
    const lookDown = mix(float(0.25), float(1.0), smoothstep(0.3, 0.6, vMap.y));
    const drop0 = shadeDrop(w, uDirU, uDirV, 0.008, 0.045, lookDown, vMap).toVar();
    // Ultra's extras (off unless the pass hands this material their uniforms)
    const ex = u.uUltra
      ? glassExtras(u, shade, { drop: drop0, w, map: vMap, p, dirU: uDirU, dirV: uDirV, lookDown, bladeA: uBladeA, bladeB: uBladeB, shape })
      : null;
    const dropRgb = (ex ? ex.col : drop0.rgb).toVar();
    const dropA = (ex ? ex.a : drop0.a).toVar();
    // The water and the blade, with their depth (the film is the other draw's)
    const outside = vMap.x.lessThan(0.0).or(vMap.y.lessThan(0.0)).or(vMap.x.greaterThan(1.0)).or(vMap.y.greaterThan(1.0));
    const empty = w.x.lessThan(0.004).and(blade.lessThan(0.01));
    const a = max(dropA, blade).toVar();
    Discard(
      vFacing
        .lessThan(0.5)
        .or(abs(vPlane).greaterThan(0.16))
        .or(outside)
        .or(ex ? empty.and(ex.any.not()) : empty)
        .or(a.lessThan(ex ? 0.02 : 0.12))
    );
    return vec4(mix(dropRgb, uBladeColor, blade), a);
  })();
  return m;
}

function side(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = outsideOit(nodeMaterial(new THREE.NodeMaterial(), "WATER_SIDE", params));
  const M = ref(u, "uMeshToChassis", "mat4");
  const uDirU = ref(u, "uDirU", "vec2");
  const uDirV = ref(u, "uDirV", "vec2");
  const uSideWet = ref(u, "uSideWet", "float");
  const uSideSlide = ref(u, "uSideSlide", "float");
  const uSideStretch = ref(u, "uSideStretch", "float");
  const uSideDetail = ref(u, "uSideDetail", "float");
  const facing = (u.uSideFacing?.value as number | undefined) ?? 0.7;
  const { shadeDrop } = waterShade(u);
  const vPc = varying(M.mul(vec4(positionGeometry, 1.0)).xyz, "vSidePc") as N;
  const vNc = varying(M.mul(vec4(normalGeometry, 0.0)).xyz, "vSideNc") as N;

  // Multi-scale bold organic beads & wind-blown rivulets with clear glass between drops
  const sideDrops = (pIn: N, cell: number, salt: number, cover: N, slideGain: number, stretchGain: number, heightScale: number): N => {
    const row = floor(pIn.y.div(cell));
    const speedVar = float(0.55).add(hash(vec2(row, salt)).mul(0.9));
    // Slight downward gravity sag at low speed, flattening into sleek horizontal wind streaks at speed
    const sag = float(0.12).div(float(1.0).add(uSideStretch.mul(0.9)));
    const adv = uSideSlide.mul(slideGain).mul(speedVar);
    const p = vec2(pIn.x.sub(adv), pIn.y.add(adv.mul(sag))).toVar();
    const id = floor(p.div(cell)).toVar();
    const present = hash(id.add(salt)).lessThanEqual(cover);
    const jitter = vec2(hash(id.add(salt + 3.1)), hash(id.add(salt + 11.3))).sub(0.5);
    const r = mix(float(0.14), float(0.32), hash(id.add(salt + 7.7))).toVar();
    const d0 = p.div(cell).sub(id).sub(0.5).sub(jitter.mul(float(0.92).sub(r.mul(2.0)))).div(r);
    const stretch = uSideStretch.mul(stretchGain).add(1.0);
    const tail = d0.x.lessThan(0.0);
    const dx = d0.x.div(select(tail, stretch, float(1.0)));
    const taper = select(tail, float(1.0).div(float(1.0).add(d0.x.negate().div(stretch).mul(0.65))), float(1.0));
    const dy = d0.y.div(taper);
    const ang = TSL.atan(dy, dx);
    const seed = hash(id.add(salt + 19.7)).mul(6.283);
    const lobe = float(1.0).add(cos(ang.mul(2.0).add(seed)).mul(0.07).div(stretch));
    const d2 = dx.mul(dx).add(dy.mul(dy)).div(lobe.mul(lobe)).toVar();
    const dome = sqrt(max(float(0.0), float(1.0).sub(d2)));
    const invDome = float(1.0).div(sqrt(max(float(0.16), float(1.0).sub(d2))));
    const edgeAA = smoothstep(float(1.0), float(0.84), d2);
    return select(
      present.and(d2.lessThan(1.0)),
      vec3(dome.mul(edgeAA).mul(r).mul(heightScale), vec2(dx, dy).mul(invDome.mul(-0.82))),
      vec3(0.0)
    );
  };

  m.fragmentNode = Fn(() => {
    const p = vec2(vPc.z.negate(), vPc.y).toVar();
    // Large hero beads (4.4 cm), medium beads (2.5 cm), and sparse bright micro pearls (1.4 cm)
    const w1 = sideDrops(p, 0.044, 0.0, uSideWet.mul(0.38), 1.25, 1.35, 1.4).toVar();
    const w2 = sideDrops(p.add(vec2(0.017, 0.011)), 0.025, 37.3, uSideWet.mul(0.32), 0.72, 0.9, 1.0).toVar();
    const w3 = sideDrops(p.add(vec2(0.007, 0.005)), 0.014, 83.1, uSideWet.mul(0.18), 0.35, 0.45, 0.65).toVar();
    const w12 = select(w1.x.greaterThanEqual(w2.x), w1, w2).toVar();
    const w = select(uSideDetail.greaterThan(0.5).and(w3.x.greaterThan(w12.x)), w3, w12).toVar();
    const dropC = shadeDrop(vec3(w.x.mul(2.4), w.yz), uDirU, uDirV, 0.01, 0.1, float(1.0)).toVar();
    Discard(
      uSideWet
        .lessThanEqual(0.0)
        .or(abs(normalize(vNc).x).lessThan(facing))
        .or(w.x.lessThanEqual(0.0))
        .or(dropC.a.lessThan(0.1))
    );
    return dropC;
  })();
  return m;
}

function visor(u: FxUniforms, params: THREE.MaterialParameters): THREE.Material {
  const m = outsideOit(nodeMaterial(new THREE.NodeMaterial(), "WATER_VISOR", params));
  const uNearZ = ref(u, "uNearZ", "float");
  const uSky = ref(u, "uSky", "color");
  const { waterAt, shadeDrop } = waterShade(u);
  const pos = positionGeometry as N;
  // At the near plane: WebGPU's clip depth runs 0..1 (1 near when reversed), the WebGL2 backend's -1..1
  m.vertexNode = Fn((builder: { renderer: { backend: { isWebGPUBackend?: boolean } } }) => {
    const near = builder.renderer.backend.isWebGPUBackend ? max(uNearZ, 0.0) : uNearZ;
    return vec4(pos.xy, near, 1.0);
  })();
  const vUv = varying(pos.xy.mul(0.5).add(0.5), "vVisorUv") as N;
  m.fragmentNode = Fn(() => {
    // Ultra: a tear-off coming away slides the old layer (its water, dirt and bugs) off to the side and fades it
    const tear = u.uTear ? ref(u, "uTear", "float") : float(0.0);
    const tearEase = tear.mul(tear);
    const at = vec2(vUv.x.add(tearEase.mul(1.3)), vUv.y.add(tearEase.mul(0.1)));
    const w = waterAt(at).toVar();
    const dropC = shadeDrop(w, vec2(1.0, 0.0), vec2(0.0, 1.0), 0.02, 0.35, float(0.5), vUv).toVar();
    // Out of focus this close to the eye: a soft, slightly milky lens rather than a crisp bead
    let col: N = mix(dropC.rgb, dropC.rgb.mul(0.9).add(uSky.mul(0.06)), 0.5);
    let a: N = dropC.a.mul(0.85);
    if (u.uUltra) {
      const on = ref(u, "uUltra", "float").greaterThan(0.5);
      const vDirt = ref(u, "uVisorDirt", "float");
      const vBugs = ref(u, "uVisorBugs", "float");
      // Grime on the visor, out of focus: soft blotches, more towards the bottom; bugs as soft dark spots
      const q = at.mul(vec2(16.0, 9.0));
      const blot = valueNoise(q.mul(1.3)).mul(0.6).add(valueNoise(q.mul(4.1)).mul(0.4));
      const dirt = vDirt.mul(smoothstep(0.3, 0.75, blot)).mul(float(1.0).sub(at.y.mul(0.5))).mul(0.5);
      const cell = floor(q.mul(1.6));
      const c = cell.add(0.5).add(vec2(hash(cell.add(2.2)), hash(cell.add(6.6))).sub(0.5).mul(0.5));
      const spot = float(1.0).sub(smoothstep(0.04, 0.16, length(q.mul(1.6).sub(c)))).mul(step(hash(cell.add(13.1)), vBugs.mul(0.3)));
      const fade = float(1.0).sub(tear);
      const grime = max(dirt, spot.mul(0.8)).mul(fade).toVar();
      const ultraCol = mix(col, vec3(0.1, 0.09, 0.07).mul(uSky.add(0.2)), grime);
      col = select(on, ultraCol, col);
      a = select(on, max(a.mul(fade), grime), a);
    }
    const aV = a.toVar();
    Discard(aV.lessThan(0.02));
    return vec4(col, aV);
  })();
  return m;
}

const windscreen: WindscreenGpu = { drop, micro, glass, side, visor };

export const effects: EffectsGpu = { rain, spray, cones, puff, windscreen };
