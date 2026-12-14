import type * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, previousFromPlaced } from "./material-hooks";
// Types only: the uniforms come in as the patch's argument
import type { CrowdUniforms } from "../crowds";

/*
 * The crowd figure's rig on WebGPU (crowds.ts RIG_GLSL, the same maths line for line): the instance's place, facing,
 * pose and colours from its instanced attributes, the time, the nearest cars and the night share from the GLSL side's
 * own `{ value }` objects.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const {
  abs,
  atan,
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  floor,
  float,
  fract,
  length,
  max,
  mix,
  normalLocal,
  normalize,
  pow,
  reference,
  select,
  sin,
  smoothstep,
  step,
  varying,
  vec3,
  vec4,
} = TSL as N;

const hash = (n: N): N => fract(sin(n).mul(43758.5453));
const rotX = (v: N, a: N): N => {
  const c = cos(a), s = sin(a);
  return vec3(v.x, v.y.mul(c).sub(v.z.mul(s)), v.y.mul(s).add(v.z.mul(c)));
};
const rotY = (v: N, a: N): N => {
  const c = cos(a), s = sin(a);
  return vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.x.negate().mul(s).add(v.z.mul(c)));
};
const rotZ = (v: N, a: N): N => {
  const c = cos(a), s = sin(a);
  return vec3(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)), v.z);
};
const is = (x: N, k: number): N => float(1.0).sub(step(0.1, abs(x.sub(k))));

registerNodePatch("crowd-figure", (material, ...args) => {
  const u = args[0] as CrowdUniforms;
  const uTime = reference("value", "float", u.uCrowdTime);
  const uNight = reference("value", "float", u.uCrowdNight);
  const uCheer = reference("value", "float", u.uCrowdCheer);
  const cars = u.uCrowdCars.value.map((v) => reference("value", "vec4", { value: v }));

  const aPlace = attribute("aPlace", "vec4");
  const aLook = attribute("aLook", "vec4");
  const aCol = attribute("aCol", "vec4");
  const aRig = attribute("aRig", "vec2");
  const position = attribute("position", "vec3");
  const normal = attribute("normal", "vec3");

  const part = aRig.x;
  const seed = aLook.x;
  const mode = aLook.y;
  const base = aPlace.xyz;
  const yaw = aPlace.w;
  const t = uTime.add(seed.mul(37.0));
  // The nearest car
  let d: N = float(1e4);
  let toCar: N = vec3(0.0, 0.0, 1.0);
  for (const c of cars) {
    const dv = c.xyz.sub(base);
    const dd = length(dv).add(float(1.0).sub(c.w).mul(1e4));
    const nearer = dd.lessThan(d);
    toCar = select(nearer, dv, toCar);
    d = select(nearer, dd, d);
  }
  d = d.toVar();
  toCar = toCar.toVar();
  const excite = clamp(float(1.0).sub(smoothstep(12.0, 80.0, d)).add(uCheer), 0.0, 1.0).toVar();
  const thr = hash(seed.mul(91.7));
  const marshal = is(mode, 2.0);
  const flashOnly = is(mode, 3.0);
  const seated = is(mode, 0.0);
  const react = clamp(excite.sub(thr.mul(0.7)).mul(2.5), 0.0, 1.0).mul(float(1.0).sub(marshal)).toVar();
  const stand = react.mul(step(0.35, fract(seed.mul(5.3))));
  const sitAmt = seated.mul(float(1.0).sub(stand)).toVar();
  const anim = floor(fract(seed.mul(13.1)).mul(4.0));
  const clap = is(anim, 0.0).mul(react);
  const wave = is(anim, 1.0).mul(react);
  const cheer = is(anim, 2.0).mul(react);
  const idleAx = mix(sin(t.mul(0.7)).mul(0.05), -0.35, sitAmt);
  const idleFx = mix(-0.15, -1.1, sitAmt);
  const clapOsc = sin(t.mul(15.0)).mul(0.5).add(0.5);
  const uaxL = mix(idleAx, -0.8, clap);
  const uaxR = uaxL;
  const uazL = float(-0.08).sub(cheer.mul(2.7));
  const uazR = float(0.08).add(cheer.mul(2.7)).add(wave.mul(2.5));
  const faxL = mix(idleFx, -0.6, clap);
  const faxR = faxL;
  const fayL = clapOsc.mul(0.35).add(0.5).mul(clap);
  const fayR = fayL.negate();
  const fazL = sin(t.mul(7.0)).mul(0.2).mul(cheer);
  const fazR = fazL.add(sin(t.mul(9.0)).mul(0.4).mul(wave));
  const jump = max(0.0, sin(t.mul(8.5))).mul(0.1).mul(cheer).mul(float(1.0).sub(sitAmt));
  // The head follows the nearest car
  const ld = rotY(toCar, yaw.negate());
  const hy = clamp(atan(ld.x, ld.z), -1.3, 1.3).mul(float(1.0).sub(smoothstep(60.0, 250.0, d))).toVar();
  const torsoYaw = hy.mul(0.35).mul(float(1.0).sub(sitAmt.mul(0.5)));
  const lean = react.mul(0.08);
  // Which part this vertex is
  const isRight = is(part, 4.0).add(is(part, 5.0)).add(is(part, 8.0)).add(is(part, 9.0));
  const isArm = step(1.5, part).mul(step(part, 5.5));
  const isFore = is(part, 3.0).add(is(part, 5.0));
  const isHead = is(part, 1.0);
  const isLeg = step(5.5, part).mul(step(part, 9.5));
  const isShin = is(part, 7.0).add(is(part, 9.0));
  const isFlash = step(9.5, part);
  const upper = float(1.0).sub(isLeg);
  const sx = mix(-1.0, 1.0, isRight);
  const uax = mix(uaxL, uaxR, isRight).mul(isArm);
  const uaz = mix(uazL, uazR, isRight).mul(isArm);
  const fax = mix(faxL, faxR, isRight).mul(isFore);
  const fay = mix(fayL, fayR, isRight).mul(isFore);
  const faz = mix(fazL, fazR, isRight).mul(isFore);
  const thighA = sitAmt.mul(-1.45).mul(isLeg);
  const shinA = sitAmt.mul(1.45).mul(isShin);
  const elbow = vec3(sx.mul(0.245), 1.13, 0.0);
  const shoulder = vec3(sx.mul(0.245), 1.42, 0.0);
  const neck = vec3(0.0, 1.5, 0.0);
  const hipC = vec3(0.0, 0.9, 0.0);
  const knee = vec3(sx.mul(0.09), 0.48, 0.0);
  const hip = vec3(sx.mul(0.09), 0.92, 0.0);
  let p: N = position;
  let n: N = normal;
  p = elbow.add(rotY(rotZ(rotX(p.sub(elbow), fax), faz), fay));
  n = rotY(rotZ(rotX(n, fax), faz), fay);
  p = shoulder.add(rotZ(rotX(p.sub(shoulder), uax), uaz));
  n = rotZ(rotX(n, uax), uaz);
  p = neck.add(rotY(p.sub(neck), hy.mul(isHead)));
  n = rotY(n, hy.mul(isHead));
  p = hipC.add(rotY(rotX(p.sub(hipC), lean.mul(upper)), torsoYaw.mul(upper)));
  n = rotY(rotX(n, lean.mul(upper)), torsoYaw.mul(upper));
  p = knee.add(rotX(p.sub(knee), shinA));
  n = rotX(n, shinA);
  p = hip.add(rotX(p.sub(hip), thighA));
  n = rotX(n, thighA);
  p = p.add(vec3(0.0, jump.sub(sitAmt.mul(0.8)), sitAmt.mul(-0.12)));
  // Only the flash of a flash point: the figure collapses to a point
  p = p.mul(float(1.0).sub(flashOnly));
  const scale = aLook.z;
  const body = base.add(rotY(p.mul(scale), yaw));
  // The camera flash: a small diamond facing the camera, at the head, for a moment
  const slot = floor(uTime.mul(12.0).add(seed.mul(7.0)));
  const on = step(hash(slot.mul(1.37).add(seed.mul(113.0))), uNight.mul(aLook.w).mul(excite.mul(0.025).add(0.0015))).toVar();
  const fc = base.add(rotY(vec3(0.0, float(1.62).sub(sitAmt.mul(0.8)), 0.28).mul(scale).mul(float(1.0).sub(flashOnly)), yaw)).toVar();
  const toCam = normalize(cameraPosition.sub(fc)).toVar();
  const right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam).add(vec3(1e-4, 0.0, 0.0)));
  const up = cross(toCam, right);
  const size = on.mul(0.07).mul(length(cameraPosition.sub(fc)).div(45.0).add(1.0));
  const flash = fc.add(right.mul(position.x).add(up.mul(position.y)).mul(size));
  const outPos = mix(body, flash, isFlash);
  const outNrm = normalize(mix(rotY(n, yaw), toCam, isFlash));
  // Colours: skin, shirt, trousers, hair (marshals all orange)
  const tone = aRig.y;
  const skin = mix(vec3(0.63, 0.42, 0.3), vec3(0.12, 0.06, 0.035), hash(seed.mul(3.1)));
  const trousers = select(aCol.w.greaterThan(1.5), aCol.xyz, mix(vec3(0.02, 0.03, 0.06), vec3(0.35, 0.3, 0.22), aCol.w));
  const hair = mix(vec3(0.01, 0.008, 0.006), vec3(0.35, 0.22, 0.08), pow(hash(seed.mul(5.7)), 3.0));
  const col = skin
    .mul(is(tone, 0.0))
    .add(aCol.xyz.mul(is(tone, 1.0)))
    .add(trousers.mul(is(tone, 2.0)))
    .add(hair.mul(is(tone, 3.0)));
  const vColor = varying(col.mul(float(1.0).sub(isFlash)), "vCrowdColor");
  const vFlash = varying(isFlash.mul(on), "vCrowdFlash");

  const m = material as unknown as { positionNode: N; colorNode: N; emissiveNode: N };
  m.positionNode = outPos;
  m.colorNode = vec4(vColor, 1.0);
  m.emissiveNode = vec3(40.0, 38.0, 35.0).mul(vFlash);
  hookStep(material as unknown as THREE.Material, "setupPosition", { after: () => void normalLocal.assign(outNrm) });
  previousFromPlaced(material as unknown as THREE.Material);
});
