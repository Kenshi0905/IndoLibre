import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  Loop,
  acos,
  add,
  bitAnd,
  clamp,
  cameraPosition,
  cos,
  dot,
  exp,
  float,
  floatBitsToUint,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  modelViewProjection,
  mul,
  normalize,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  sub,
  uint,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
// Types only: the shared values come in through createSky's `look`, so this chunk shares no module with WebGL's
import type { NodeSkyKit, NodeSkyLook } from "../golden-hour-environment";

/*
 * The classic sky on WebGPU: three's SkyMesh (the TSL twin of the Sky the WebGL path draws) copied here with the same
 * changes the GLSL side patches into Sky (golden-hour-environment.ts configureSkyUniforms): the sun disc capped, the
 * radiance scaled, rain greying it, the night sky and stars (night-sky.ts), a cloud clock of our own and the dome pinned
 * to the far plane of a reversed depth buffer. The uniforms carry the same names under `material.uniforms`, so the
 * shared code drives either sky the same way.
 */

type F = THREE.Node<"float">;
type V2 = THREE.Node<"vec2">;
type V3 = THREE.Node<"vec3">;

const v3 = (c: readonly number[]) => vec3(c[0], c[1], c[2]);

/** The night sky's glow and stars added to `out` (night-sky.ts nightSkyGlsl, the same maths) */
export function addNightSky(look: NodeSkyLook, out: V3, dir: V3, night: F, stars: F, pixelAngle: F): void {
  const h = dir.y;
  out.addAssign(mix(v3(look.nightHorizon), v3(look.nightZenith), smoothstep(-0.04, 0.55, h)).mul(night));
  If(stars.greaterThan(0.002).and(h.greaterThan(0.03)), () => {
    const cell = floor(dir.mul(360.0)).toVar();
    const rnd = fract(
      sin(vec3(dot(cell, vec3(127.1, 311.7, 74.7)), dot(cell, vec3(269.5, 183.3, 246.1)), dot(cell, vec3(113.5, 271.9, 124.6)))).mul(
        43758.5453
      )
    ).toVar();
    If(rnd.x.greaterThan(0.989), () => {
      const star = normalize(cell.add(0.15).add(fract(rnd.mul(7.31)).mul(0.7)).div(360.0));
      const px = length(dir.sub(star)).div(max(pixelAngle, 1e-6));
      const mag = float(0.05).add(pow(rnd.y, 9.0).mul(0.9));
      const tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.88, 0.72), rnd.z);
      out.addAssign(tint.mul(mag.mul(exp(px.mul(px).mul(-1.4))).mul(smoothstep(0.03, 0.25, h)).mul(stars)));
    });
  });
}

/** A colour with any NaN or infinite component turned black (the GLSL side's lcFinite, finite-guard.ts) */
export const finiteRgb = (c: V3): V3 => {
  // Any non-finite channel makes the sum non-finite; its exponent bits are then all ones
  const bits = floatBitsToUint(c.x.add(c.y).add(c.z)) as unknown as ReturnType<typeof uint>;
  const exponent = bitAnd(bits, uint(0x7f800000)) as unknown as ReturnType<typeof uint>;
  return select(exponent.equal(uint(0x7f800000)), vec3(0.0), c) as unknown as V3;
};

export interface ClassicSkyMesh extends THREE.Mesh {
  readonly isNodeSky: true;
  material: THREE.NodeMaterial & { uniforms: Record<string, { value: unknown }> };
}

function createClassicSky(look: NodeSkyLook): ClassicSkyMesh {
  const { sunDiscMax } = look;
  const material = new THREE.NodeMaterial();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  const u = {
    turbidity: uniform(2),
    rayleigh: uniform(1),
    mieCoefficient: uniform(0.005),
    mieDirectionalG: uniform(0.8),
    sunPosition: uniform(new THREE.Vector3()),
    cloudScale: uniform(0.0002),
    cloudSpeed: uniform(0.00002),
    cloudCoverage: uniform(0.4),
    cloudDensity: uniform(0.4),
    cloudElevation: uniform(0.5),
    showSunDisc: uniform(1),
    // The cloud clock: the session sets it from its seed (the GLSL Sky's `time` uniform), not three's global time
    time: uniform(0),
    skyRadianceScale: uniform(1),
    nightSky: uniform(0),
    nightStars: uniform(0),
    rainVeil: uniform(0),
  };

  const vSunDirection = varyingProperty("vec3");
  const vSunE = varyingProperty("float");
  const vBetaR = varyingProperty("vec3");
  const vBetaM = varyingProperty("vec3");

  material.vertexNode = Fn((builder: { renderer: { reversedDepthBuffer?: boolean } }) => {
    const e = float(2.718281828459045);
    const totalRayleigh = vec3(5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5);
    const MieConst = vec3(1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14);
    const cutoffAngle = float(1.6110731556870734);
    const steepness = float(1.5);
    const EE = float(1000.0);
    const sunDirection = normalize(u.sunPosition);
    vSunDirection.assign(sunDirection);
    const zenithAngleCos = clamp(sunDirection.y, -1, 1);
    vSunE.assign(EE.mul(max(0.0, float(1.0).sub(pow(e, cutoffAngle.sub(acos(zenithAngleCos)).div(steepness).negate())))));
    const sunfade = float(1.0).sub(clamp(float(1.0).sub(exp(u.sunPosition.y.div(450000.0))), 0, 1));
    const rayleighCoefficient = u.rayleigh.sub(float(1.0).mul(float(1.0).sub(sunfade)));
    vBetaR.assign(totalRayleigh.mul(rayleighCoefficient));
    const c = float(0.2).mul(u.turbidity).mul(10e-18);
    const totalMie = float(0.434).mul(c).mul(MieConst);
    vBetaM.assign(totalMie.mul(u.mieCoefficient));
    const position = modelViewProjection as unknown as THREE.Node<"vec4">;
    // The dome on the far plane: depth 0 under a reversed depth buffer (or it would sit in front of everything)
    if (builder.renderer.reversedDepthBuffer === true) position.z.assign(0.0);
    else position.z.assign(position.w);
    return position;
  })();

  material.colorNode = Fn(() => {
    const pi = float(3.141592653589793);
    const rayleighZenithLength = float(8.4e3);
    const mieZenithLength = float(1.25e3);
    const sunAngularDiameterCos = float(0.9999566769464484);
    const THREE_OVER_SIXTEENPI = float(0.05968310365946075);
    const ONE_OVER_FOURPI = float(0.07957747154594767);
    const direction = normalize(positionWorld.sub(cameraPosition)).toVar();
    const zenithAngle = acos(max(0.0, direction.y));
    const inverse = float(1.0).div(cos(zenithAngle).add(float(0.15).mul(pow(float(93.885).sub(zenithAngle.mul(180.0).div(pi)), -1.253))));
    const sR = rayleighZenithLength.mul(inverse);
    const sM = mieZenithLength.mul(inverse);
    const Fex = exp(mul(vBetaR, sR).add(mul(vBetaM, sM)).negate()).toVar();
    const cosTheta = dot(direction, vSunDirection).toVar();
    const c = cosTheta.mul(0.5).add(0.5);
    const rPhase = THREE_OVER_SIXTEENPI.mul(float(1.0).add(pow(c, 2.0)));
    const betaRTheta = vBetaR.mul(rPhase);
    const g2 = pow(u.mieDirectionalG, 2.0);
    const inv = float(1.0).div(pow(float(1.0).sub(float(2.0).mul(u.mieDirectionalG).mul(cosTheta)).add(g2), 1.5));
    const mPhase = ONE_OVER_FOURPI.mul(float(1.0).sub(g2)).mul(inv);
    const betaMTheta = vBetaM.mul(mPhase);
    const Lin = pow(vSunE.mul(add(betaRTheta, betaMTheta).div(add(vBetaR, vBetaM))).mul(sub(1.0, Fex)), vec3(1.5)).toVar();
    Lin.mulAssign(
      mix(
        vec3(1.0),
        pow(vSunE.mul(add(betaRTheta, betaMTheta).div(add(vBetaR, vBetaM))).mul(Fex), vec3(1.0 / 2.0)),
        clamp(pow(sub(1.0, vSunDirection.y), 5.0), 0.0, 1.0)
      )
    );
    const L0 = vec3(0.1).mul(Fex);
    const sundisc = clamp(cosTheta.sub(sunAngularDiameterCos).mul(50000.0), 0.0, 1.0).mul(u.showSunDisc);
    // The stock disc reaches ~60000: capped as on WebGL (SUN_DISC_MAX)
    const sundiscColor = min(min(vSunE.mul(Fex), 80.0).mul(760.0).mul(sundisc), vec3(sunDiscMax)).toVar();
    const texColor = add(Lin, L0).mul(0.04).add(sundiscColor).add(vec3(0.0, 0.0003, 0.00075)).toVar();

    const gradient = Fn(([i]: [V2]) => {
      const p = fract(i.xyx.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
      p.addAssign(dot(p, p.yzx.add(33.33)));
      return fract(p.xx.add(p.yz).mul(p.zy)).mul(2.0).sub(1.0);
    });
    const noise = Fn(([p]: [V2]) => {
      const i = floor(p);
      const f = fract(p);
      const w = f.mul(f).mul(f).mul(f.mul(f.mul(6.0).sub(15.0)).add(10.0));
      const a = dot(gradient(i), f);
      const b = dot(gradient(i.add(vec2(1.0, 0.0))), f.sub(vec2(1.0, 0.0)));
      const cc = dot(gradient(i.add(vec2(0.0, 1.0))), f.sub(vec2(0.0, 1.0)));
      const d = dot(gradient(i.add(vec2(1.0, 1.0))), f.sub(vec2(1.0, 1.0)));
      return mix(mix(a, b, w.x), mix(cc, d, w.x), w.y).mul(1.6);
    });
    const fbm = Fn(([position, drift]: [V2, F]) => {
      const p = vec2(position).toVar();
      const result = float(0.0).toVar();
      const amplitude = float(1.0).toVar();
      Loop(4, () => {
        result.addAssign(amplitude.mul(noise(p)));
        amplitude.mulAssign(0.5);
        p.mulAssign(2.0);
        p.addAssign(drift);
      });
      return result;
    });

    If(direction.y.greaterThan(0.0).and(u.cloudCoverage.greaterThan(0.0)), () => {
      const elevation = mix(1.0, 0.1, u.cloudElevation);
      const cloudUV = direction.xz.div(direction.y.mul(elevation)).toVar();
      cloudUV.mulAssign(u.cloudScale);
      cloudUV.addAssign(u.time.mul(u.cloudSpeed));
      const evolve = u.time.mul(u.cloudSpeed).mul(300.0);
      const cloudNoise = fbm(cloudUV.mul(1000.0), evolve).mul(0.7).add(0.5).clamp(0.0, 1.0).toVar();
      const region = noise(cloudUV.mul(300.0)).mul(0.37).add(0.5);
      const cov = clamp(u.cloudCoverage.add(region.sub(0.5).mul(0.6)), 0.0, 1.0);
      const threshold = sub(1.0, cov).toVar();
      const cloudMask = smoothstep(threshold, threshold.add(0.3), cloudNoise).toVar();
      const horizonFade = smoothstep(0.0, add(0.03, mul(0.06, u.cloudElevation)), direction.y);
      cloudMask.mulAssign(horizonFade);
      const dayFactor = smoothstep(-0.08, 0.3, vSunDirection.y);
      const sunColor = vSunE.mul(Fex).mul(0.22).mul(0.04).toVar();
      const skyAmbient = Lin.mul(0.04).add(vec3(0.0, 0.0003, 0.00075));
      const depth = max(0.0, cloudNoise.sub(threshold)).toVar();
      const beer = exp(depth.mul(-4.0)).toVar();
      const powder = sub(1.0, beer.mul(beer));
      const shade = mix(0.45, 1.0, beer.mul(powder).mul(2.6).clamp(0.0, 1.0));
      const silver = float(0.51).div(pow(sub(1.49, cosTheta.mul(1.4)), 1.5)).clamp(0.0, 3.0);
      const edge = cloudMask.mul(sub(1.0, cloudMask)).mul(4.0);
      const cloudColor = skyAmbient.add(sunColor.mul(shade)).toVar();
      cloudColor.addAssign(sunColor.mul(silver).mul(edge).mul(0.6));
      cloudColor.mulAssign(dayFactor.max(0.03));
      const alpha = sub(1.0, exp(depth.mul(u.cloudDensity).mul(-12.0))).mul(horizonFade).toVar();
      texColor.subAssign(L0.mul(0.04).add(sundiscColor).mul(alpha));
      const cloudAerial = mix(texColor, cloudColor, Fex);
      texColor.assign(mix(texColor, cloudAerial, alpha));
    });

    // Our additions, as the GLSL patch: radiance scale, rain greying, the night sky
    const out = texColor.mul(u.skyRadianceScale).toVar();
    out.assign(mix(out, vec3(dot(out, vec3(0.2126, 0.7152, 0.0722))).mul(vec3(0.93, 0.96, 1.0)), u.rainVeil));
    addNightSky(look, out as unknown as V3, direction as unknown as V3, u.nightSky as unknown as F, u.nightStars as unknown as F, length(fwidth(direction)));
    // A non-finite texel would turn the baked environment NaN (the WebGL bake guards its cube copy the same way)
    return vec4(finiteRgb(out as unknown as V3), 1.0);
  })();

  material.side = THREE.BackSide;
  material.depthWrite = false;
  material.fog = false;
  const sky = mesh as unknown as ClassicSkyMesh;
  (sky as { isNodeSky: boolean }).isNodeSky = true;
  // A copy: the graph holds the nodes themselves, whatever is put in their place here
  sky.material.uniforms = { ...u };
  return sky;
}

/** The classic sky and the environment bake's GPU parts on WebGPU (golden-hour-environment.ts NodeSkyKit) */
export const nodeSky: NodeSkyKit = {
  createSky: (look) => createClassicSky(look) as unknown as ReturnType<NodeSkyKit["createSky"]>,
  createPmrem: (renderer) => new THREE.PMREMGenerator(renderer as unknown as THREE.Renderer) as unknown as ReturnType<NodeSkyKit["createPmrem"]>,
  createCubeTarget: (size) =>
    new THREE.CubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false }) as unknown as ReturnType<NodeSkyKit["createCubeTarget"]>,
};
