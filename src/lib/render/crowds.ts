import * as THREE from "three";
import { markMovesVertices } from "./depth-prepass";
import type { BuiltTrackData } from "@/lib/track-data";
import type { GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { POST_RE, forEachWorldTriangle, materialNames, placedMarshalStations, postsFromMeshes } from "./marshal-stations";
import { DETAIL_LAYER } from "./layers";
import { applyNodePatch } from "./node-patches";

/**
 * Animated spectators in the grandstands, marshals at the marshal posts, and camera flashes in the stands at night
 * (off unless `?crowd-flashes=on`):
 * one instanced draw for all of them.
 *
 * The figure is self-made: twelve boxes (torso, hips, head, hair, upper arms, forearms, thighs, shins) and a flash
 * quad, about 120 triangles. Each vertex carries its body part, and the vertex shader poses the part (a rigid
 * twelve-bone rig evaluated per vertex, no bone texture): sitting, standing up, clapping, waving, cheering with
 * little jumps, the head turning to follow the nearest car. Everything per instance (place, facing, size, colours,
 * the seed that picks the animation and its phase) is an instanced attribute, and everything per frame is a uniform
 * (the time, the nearest cars, the night share), so a frame writes no buffer: the instances are re-picked round the
 * camera a few times a second (distance, a loose view cone, thinning with distance).
 *
 * Where they go, from the circuit's own model:
 * - circuits whose model already has its crowd (photo cards, 3D people) keep it: no figures are added there, only
 *   the camera flashes on those crowd meshes at night;
 * - otherwise the seat areas of the grandstands (upward faces of the seat and stand materials, thin steps and seat
 *   pans rather than roofs and decks) get seated spectators, facing the nearest point of the track;
 * - a circuit with marshal posts and no marshals of its own gets two at each post; one with neither gets marshals
 *   along the track behind the barriers, on the colliders' ground.
 * Placeholder crowd meshes (flat boxes standing in for people) are hidden while the figures are drawn.
 *
 * The mesh lives on DETAIL_LAYER: the main view draws it, the sun's shadow cascades, the cars' reflection probe and
 * the mirrors do not, so it adds one draw to the main pass and nothing to the others. It is never added under the
 * circuit's root (physics, AI and the camera raycasts read that tree).
 *
 * Tiers: Low none; Medium sparse and near; High full; Ultra denser and further (the `crowds` Ultra extra).
 * The WebGPU twin of the shader is the `crowd-figure` node patch (webgpu/crowds.ts).
 */

export type CrowdTier = "off" | "medium" | "high" | "ultra";

/** Per-tier limits: the most instances drawn, how far, and the share of the placed seats kept */
const TIERS: Record<Exclude<CrowdTier, "off">, { cap: number; radius: number; density: number }> = {
  medium: { cap: 1500, radius: 140, density: 0.4 },
  high: { cap: 4000, radius: 230, density: 0.75 },
  ultra: { cap: 9000, radius: 340, density: 1 },
};
const MAX_CAP = TIERS.ultra.cap;

/** Kinds of placed instance (aLook.y): the shader's modes */
const MODE_SEATED = 0;
const MODE_MARSHAL = 2;
const MODE_FLASH_ONLY = 3;

/** How many seats and flash points a circuit may hold at most (before the per-frame pick) */
const MAX_SEATS = 16000;
const MAX_FLASH_POINTS = 3000;
const MAX_MARSHALS = 160;
/** A flash point stands for several people (they are sparser than seats): its flashes come that much more often */
const FLASH_POINT_RATE = 5;

/** Materials of the circuit's own people (photo cards or 3D figures): a circuit with them keeps its crowd */
const CROWD_RE = /crowd|people|spectat|3d_?people|peoplesit|public/i;
/** Seat and grandstand materials whose upward faces can hold a seated spectator */
const SEAT_RE = /seat|grandst|gstand|tribun|bleach|woodstand|stair|pstand|stand_crowd|^stand[ab]$/i;
/** Parts of a stand nobody sits on */
const SEAT_EXCLUDE_RE =
  /canopy|roof|dach|frame|scaffold|banner|metal|conc|rail|marsh|food|trailer|windmill|alpha|fence|barr|light|sign|number|post|flare/i;
/** The circuit's own marshals (people, not the posts) */
const MARSHAL_PEOPLE_RE = /marshal(l)?s?$|marshal\d|dmarshal|^marsh_(or|p)\d|^workers?$/i;
/** Flat placeholder crowds that the figures replace (hidden while they are drawn) */
const PROXY_CROWD = new Set(["Stand_Crowd"]);
/** Below these many triangles a circuit's own crowd or marshal meshes are a stray prop, not a crowd */
const OWN_CROWD_MIN_TRIS = 1500;
/** ...or this much crowd surface (m2): photo cards are a few big quads */
const OWN_CROWD_MIN_AREA = 150;
const OWN_MARSHALS_MIN_TRIS = 300;

/** Linear shirt colours: whites, darks, team colours, fan-zone brights */
const SHIRTS: readonly [number, number, number][] = [
  [0.8, 0.8, 0.78], [0.75, 0.74, 0.7], [0.02, 0.02, 0.025], [0.05, 0.05, 0.06], [0.55, 0.02, 0.02], [0.03, 0.08, 0.45],
  [0.01, 0.02, 0.12], [0.75, 0.5, 0.01], [0.02, 0.3, 0.06], [0.8, 0.22, 0.01], [0.25, 0.25, 0.26], [0.25, 0.5, 0.75],
  [0.6, 0.12, 0.3], [0.5, 0.5, 0.48], [0.9, 0.86, 0.6], [0.01, 0.25, 0.3],
];
const MARSHAL_ORANGE: readonly [number, number, number] = [0.85, 0.2, 0.012];

export interface CrowdUniforms {
  uCrowdTime: { value: number };
  /** The nearest cars: xyz, w = 1 for a car present */
  uCrowdCars: { value: THREE.Vector4[] };
  /** 0 by day .. 1 at night: the camera flashes' share */
  uCrowdNight: { value: number };
  /** A cheer for everyone (race moments), 0..1 */
  uCrowdCheer: { value: number };
}
export const CROWD_CARS = 6;

/**
 * The camera flashes in the stands at night are off unless `?crowd-flashes=on`: players found them distracting.
 * Off, the night share stays 0, so no flash quad lights and the flash-only points are never picked.
 */
const crowdFlashesOn = (): boolean =>
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("crowd-flashes") === "on";

/**
 * One set for every crowd material: WebGPU shares one node build between materials with the same cache key, so the
 * values it reads must not belong to one session's material (a later session would read a disposed one's)
 */
const crowdUniforms: CrowdUniforms = {
  uCrowdTime: { value: 0 },
  uCrowdCars: { value: Array.from({ length: CROWD_CARS }, () => new THREE.Vector4(0, -1e4, 0, 0)) },
  uCrowdNight: { value: 0 },
  uCrowdCheer: { value: 0 },
};

/** The figure's rig: GLSL (the WebGPU twin in webgpu/crowds.ts follows it line for line) */
const RIG_GLSL = /* glsl */ `
attribute vec4 aPlace;
attribute vec4 aLook;
attribute vec4 aCol;
attribute vec2 aRig;
uniform float uCrowdTime;
uniform vec4 uCrowdCars[${CROWD_CARS}];
uniform float uCrowdNight;
uniform float uCrowdCheer;
varying vec3 vCrowdColor;
varying float vCrowdFlash;
float crowdHash(float n) { return fract(sin(n) * 43758.5453); }
vec3 crowdRotX(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }
vec3 crowdRotY(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); }
vec3 crowdRotZ(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z); }
float crowdIs(float part, float k) { return 1.0 - step(0.1, abs(part - k)); }
void crowdRig(out vec3 pos, out vec3 nrm) {
  float part = aRig.x;
  float seed = aLook.x;
  float mode = aLook.y;
  vec3 base = aPlace.xyz;
  float yaw = aPlace.w;
  float t = uCrowdTime + seed * 37.0;
  // The nearest car
  float d = 1e4;
  vec3 toCar = vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < ${CROWD_CARS}; i++) {
    vec4 c = uCrowdCars[i];
    vec3 dv = c.xyz - base;
    float dd = length(dv) + (1.0 - c.w) * 1e4;
    if (dd < d) { d = dd; toCar = dv; }
  }
  float excite = clamp(1.0 - smoothstep(12.0, 80.0, d) + uCrowdCheer, 0.0, 1.0);
  float thr = crowdHash(seed * 91.7);
  float marshal = crowdIs(mode, 2.0);
  float flashOnly = crowdIs(mode, 3.0);
  float seated = crowdIs(mode, 0.0);
  float react = clamp((excite - thr * 0.7) * 2.5, 0.0, 1.0) * (1.0 - marshal);
  float stand = react * step(0.35, fract(seed * 5.3));
  float sitAmt = seated * (1.0 - stand);
  float anim = floor(fract(seed * 13.1) * 4.0);
  float clap = crowdIs(anim, 0.0) * react;
  float wave = crowdIs(anim, 1.0) * react;
  float cheer = crowdIs(anim, 2.0) * react;
  // Arms: idle standing hangs and sways, seated rests the forearms on the lap
  float idleAx = mix(0.05 * sin(t * 0.7), -0.35, sitAmt);
  float idleFx = mix(-0.15, -1.1, sitAmt);
  float clapOsc = 0.5 + 0.5 * sin(t * 15.0);
  float uaxL = mix(idleAx, -0.8, clap);
  float uaxR = uaxL;
  float uazL = -0.08 - 2.7 * cheer;
  float uazR = 0.08 + 2.7 * cheer + 2.5 * wave;
  float faxL = mix(idleFx, -0.6, clap);
  float faxR = faxL;
  float fayL = (0.5 + 0.35 * clapOsc) * clap;
  float fayR = -fayL;
  float fazL = 0.2 * sin(t * 7.0) * cheer;
  float fazR = 0.2 * sin(t * 7.0) * cheer + 0.4 * sin(t * 9.0) * wave;
  float jump = max(0.0, sin(t * 8.5)) * 0.1 * cheer * (1.0 - sitAmt);
  // The head follows the nearest car
  vec3 ld = crowdRotY(toCar, -yaw);
  float hy = clamp(atan(ld.x, ld.z), -1.3, 1.3) * (1.0 - smoothstep(60.0, 250.0, d));
  float torsoYaw = hy * 0.35 * (1.0 - 0.5 * sitAmt);
  float lean = 0.08 * react;
  // Which part this vertex is
  float isRight = crowdIs(part, 4.0) + crowdIs(part, 5.0) + crowdIs(part, 8.0) + crowdIs(part, 9.0);
  float isArm = step(1.5, part) * step(part, 5.5);
  float isFore = crowdIs(part, 3.0) + crowdIs(part, 5.0);
  float isHead = crowdIs(part, 1.0);
  float isLeg = step(5.5, part) * step(part, 9.5);
  float isShin = crowdIs(part, 7.0) + crowdIs(part, 9.0);
  float isFlash = step(9.5, part);
  float upper = 1.0 - isLeg;
  float sx = mix(-1.0, 1.0, isRight);
  float uax = mix(uaxL, uaxR, isRight) * isArm;
  float uaz = mix(uazL, uazR, isRight) * isArm;
  float fax = mix(faxL, faxR, isRight) * isFore;
  float fay = mix(fayL, fayR, isRight) * isFore;
  float faz = mix(fazL, fazR, isRight) * isFore;
  float thighA = -1.45 * sitAmt * isLeg;
  float shinA = 1.45 * sitAmt * isShin;
  vec3 elbow = vec3(0.245 * sx, 1.13, 0.0);
  vec3 shoulder = vec3(0.245 * sx, 1.42, 0.0);
  vec3 neck = vec3(0.0, 1.5, 0.0);
  vec3 hipC = vec3(0.0, 0.9, 0.0);
  vec3 knee = vec3(0.09 * sx, 0.48, 0.0);
  vec3 hip = vec3(0.09 * sx, 0.92, 0.0);
  vec3 p = position;
  vec3 n = normal;
  p = elbow + crowdRotY(crowdRotZ(crowdRotX(p - elbow, fax), faz), fay);
  n = crowdRotY(crowdRotZ(crowdRotX(n, fax), faz), fay);
  p = shoulder + crowdRotZ(crowdRotX(p - shoulder, uax), uaz);
  n = crowdRotZ(crowdRotX(n, uax), uaz);
  p = neck + crowdRotY(p - neck, hy * isHead);
  n = crowdRotY(n, hy * isHead);
  p = hipC + crowdRotY(crowdRotX(p - hipC, lean * upper), torsoYaw * upper);
  n = crowdRotY(crowdRotX(n, lean * upper), torsoYaw * upper);
  p = knee + crowdRotX(p - knee, shinA);
  n = crowdRotX(n, shinA);
  p = hip + crowdRotX(p - hip, thighA);
  n = crowdRotX(n, thighA);
  p += vec3(0.0, jump - 0.8 * sitAmt, -0.12 * sitAmt);
  // Only the flash of a flash point (a circuit's own crowd): the figure collapses to a point
  p *= 1.0 - flashOnly;
  float scale = aLook.z;
  vec3 body = base + crowdRotY(p * scale, yaw);
  // The camera flash: a small diamond facing the camera, at the head, for a moment
  float slot = floor(uCrowdTime * 12.0 + seed * 7.0);
  float on = step(crowdHash(slot * 1.37 + seed * 113.0), uCrowdNight * aLook.w * (0.0015 + 0.025 * excite));
  vec3 fc = base + crowdRotY(vec3(0.0, 1.62 - 0.8 * sitAmt, 0.28) * scale * (1.0 - flashOnly), yaw);
  vec3 toCam = normalize(cameraPosition - fc);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam) + vec3(1e-4, 0.0, 0.0));
  vec3 up = cross(toCam, right);
  float size = on * 0.07 * (1.0 + length(cameraPosition - fc) / 45.0);
  vec3 flash = fc + (right * position.x + up * position.y) * size;
  pos = mix(body, flash, isFlash);
  nrm = normalize(mix(crowdRotY(n, yaw), toCam, isFlash));
  // Colours: skin, shirt, trousers, hair (marshals all orange)
  float tone = aRig.y;
  vec3 skin = mix(vec3(0.63, 0.42, 0.3), vec3(0.12, 0.06, 0.035), crowdHash(seed * 3.1));
  vec3 trousers = aCol.w > 1.5 ? aCol.rgb : mix(vec3(0.02, 0.03, 0.06), vec3(0.35, 0.3, 0.22), aCol.w);
  vec3 hair = mix(vec3(0.01, 0.008, 0.006), vec3(0.35, 0.22, 0.08), pow(crowdHash(seed * 5.7), 3.0));
  vec3 col = skin * crowdIs(tone, 0.0) + aCol.rgb * crowdIs(tone, 1.0) + trousers * crowdIs(tone, 2.0) + hair * crowdIs(tone, 3.0);
  vCrowdColor = col * (1.0 - isFlash);
  vCrowdFlash = isFlash * on;
}
`;

/** Box list of the figure: centre, size, part, tone (0 skin, 1 shirt, 2 trousers, 3 hair) */
const BOXES: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
  [0, 1.19, 0, 0.36, 0.56, 0.21, 0, 1], // torso
  [0, 0.86, 0, 0.32, 0.14, 0.2, 0, 2], // hips
  [0, 1.62, 0.01, 0.17, 0.22, 0.19, 1, 0], // head
  [0, 1.745, -0.005, 0.18, 0.05, 0.2, 1, 3], // hair
  [-0.245, 1.27, 0, 0.09, 0.3, 0.1, 2, 1], // left upper arm
  [-0.245, 0.98, 0, 0.08, 0.3, 0.09, 3, 0], // left forearm
  [0.245, 1.27, 0, 0.09, 0.3, 0.1, 4, 1], // right upper arm
  [0.245, 0.98, 0, 0.08, 0.3, 0.09, 5, 0], // right forearm
  [-0.09, 0.69, 0, 0.14, 0.46, 0.16, 6, 2], // left thigh
  [-0.09, 0.25, 0, 0.12, 0.5, 0.13, 7, 2], // left shin
  [0.09, 0.69, 0, 0.14, 0.46, 0.16, 8, 2], // right thigh
  [0.09, 0.25, 0, 0.12, 0.5, 0.13, 9, 2], // right shin
];

/** The figure (boxes without their bottoms, flat-shaded) and the flash diamond */
export function buildFigureGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const rig: number[] = [];
  const idx: number[] = [];
  const face = (c: THREE.Vector3, n: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, part: number, tone: number) => {
    const i0 = pos.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(c.x + u.x * a + v.x * b, c.y + u.y * a + v.y * b, c.z + u.z * a + v.z * b);
      nrm.push(n.x, n.y, n.z);
      rig.push(part, tone);
    }
    idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
  };
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (const [cx, cy, cz, sx, sy, sz, part, tone] of BOXES) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    // u × v = n for counter-clockwise front faces
    face(V(cx, cy, cz + hz), V(0, 0, 1), V(hx, 0, 0), V(0, hy, 0), part, tone);
    face(V(cx, cy, cz - hz), V(0, 0, -1), V(-hx, 0, 0), V(0, hy, 0), part, tone);
    face(V(cx + hx, cy, cz), V(1, 0, 0), V(0, 0, -hz), V(0, hy, 0), part, tone);
    face(V(cx - hx, cy, cz), V(-1, 0, 0), V(0, 0, hz), V(0, hy, 0), part, tone);
    face(V(cx, cy + hy, cz), V(0, 1, 0), V(hx, 0, 0), V(0, 0, -hz), part, tone);
  }
  // The flash: a diamond in the quad's own plane (the shader turns it to the camera)
  const f0 = pos.length / 3;
  for (const [x, y] of [[0, 1], [-1, 0], [0, -1], [1, 0]]) {
    pos.push(x, y, 0);
    nrm.push(0, 0, 1);
    rig.push(10, 4);
  }
  idx.push(f0, f0 + 1, f0 + 2, f0, f0 + 2, f0 + 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute("aRig", new THREE.Float32BufferAttribute(rig, 2));
  g.setIndex(idx);
  return g;
}

/** Placed instances (all of them; the per-frame pick draws a subset) */
interface Placement {
  count: number;
  place: Float32Array;
  look: Float32Array;
  col: Float32Array;
  /** A share in 0..1 per instance: kept when below the tier's density (seats only; marshals and flashes always) */
  keep: Float32Array;
}

/** Seeded random numbers (mulberry32), so a circuit's crowd sits the same every session */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function triangleCount(mesh: THREE.Mesh): number {
  const g = mesh.geometry;
  const n = g.index ? g.index.count : (g.getAttribute("position")?.count ?? 0);
  return Math.floor(n / 3) * ((mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1);
}

export interface CrowdSurvey {
  seats: number;
  marshals: number;
  flashPoints: number;
  ownCrowd: boolean;
  ownMarshals: boolean;
  posts: number;
  /** Diagnostics: seat meshes, their triangles facing up, those thin enough to sit on, the points sampled on them */
  seatMeshes: number;
  upTris: number;
  thinTris: number;
  candidates: number;
}

/**
 * Finds where the crowd goes in the circuit's model (see the file comment). `ground` seats the fallback marshals on
 * the colliders' ground; without it they are left out.
 */
function placeCrowd(
  root: THREE.Object3D,
  track: BuiltTrackData,
  ground: GroundQuery | null,
  seed: number
): { placement: Placement; proxies: THREE.Mesh[]; survey: CrowdSurvey } {
  root.updateMatrixWorld(true);
  const crowdMeshes: THREE.Mesh[] = [];
  const seatMeshes: THREE.Mesh[] = [];
  const postMeshes: THREE.Mesh[] = [];
  const proxies: THREE.Mesh[] = [];
  let crowdTris = 0;
  let marshalTris = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const names = materialNames(mesh);
    const tris = triangleCount(mesh);
    for (const name of names) {
      if (PROXY_CROWD.has(name)) {
        proxies.push(mesh);
        seatMeshes.push(mesh);
      } else if (CROWD_RE.test(name)) {
        crowdTris += tris;
        crowdMeshes.push(mesh);
      } else if (SEAT_RE.test(name) && !SEAT_EXCLUDE_RE.test(name)) seatMeshes.push(mesh);
      if (MARSHAL_PEOPLE_RE.test(name)) marshalTris += tris;
      else if (POST_RE.test(name)) postMeshes.push(mesh);
      break;
    }
  });
  let crowdArea = 0;
  if (crowdTris < OWN_CROWD_MIN_TRIS) {
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
    for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      crowdArea += n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).length() / 2;
    });
  }
  const ownCrowd = crowdTris >= OWN_CROWD_MIN_TRIS || crowdArea >= OWN_CROWD_MIN_AREA;
  const ownMarshals = marshalTris >= OWN_MARSHALS_MIN_TRIS;
  const random = rng(seed);
  const place: number[] = [];
  const look: number[] = [];
  const col: number[] = [];
  const keep: number[] = [];
  const projectYaw = (x: number, z: number): { yaw: number; lateral: number; halfWidth: number; trackY: number } => {
    const proj = track.projectWorldToTrack(x, z);
    const sp = proj.sample.position;
    return {
      yaw: Math.atan2(sp.x - x, sp.z - z),
      lateral: Math.abs(proj.lateralOffset),
      halfWidth: proj.sample.width / 2,
      trackY: sp.y,
    };
  };
  /** `rate` scales the instance's camera flashes (none for marshals, more for the sparser flash points) */
  const push = (
    x: number, y: number, z: number, yaw: number, mode: number, shirt: readonly number[], trousers: number, k: number, rate: number
  ) => {
    place.push(x, y, z, yaw);
    look.push(random() * 100, mode, 0.92 + random() * 0.16, rate);
    col.push(shirt[0], shirt[1], shirt[2], trousers);
    keep.push(k);
  };

  // Seated spectators on the empty stands; on a circuit with its own crowd (often painted on the stands), flash
  // points in their place
  let seats = 0;
  let flashPoints = 0;
  let upTris = 0, thinTris = 0, candidateCount = 0;
  if (seatMeshes.length > 0) {
    const cells = new Set<string>();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Vector3();
    const candidates: number[] = [];
    /** Candidates on upright seat panels: the panel's horizontal normal, to put the person on the track's side */
    const panelNormals = new Map<number, [number, number]>();
    const keyOf = (v: THREE.Vector3) => `${Math.round(v.x / 0.5)},${Math.round(v.y / 0.5)},${Math.round(v.z / 0.5)}`;
    for (const mesh of seatMeshes) {
      // Seats modelled as upright panels (their backs alone): a person sits in front of each, at its foot
      const panels = materialNames(mesh).some((name) => /seat/i.test(name));
      forEachWorldTriangle(mesh, (a, b, c, flip) => {
        e1.subVectors(b, a);
        e2.subVectors(c, a);
        n.crossVectors(e1, e2);
        const len = n.length();
        if (len < 1e-6) return;
        const ny = (n.y / len) * (flip ? -1 : 1);
        if (panels && Math.abs(ny) < 0.25) {
          const footY = Math.min(a.y, b.y, c.y);
          let count = (len / 2) * 1.2;
          count = Math.floor(count) + (random() < count - Math.floor(count) ? 1 : 0);
          for (let i = 0; i < count; i++) {
            let u = random(), v = random();
            if (u + v > 1) { u = 1 - u; v = 1 - v; }
            q.copy(a).addScaledVector(e1, u).addScaledVector(e2, v);
            q.y = footY;
            const key = keyOf(q);
            if (cells.has(key)) continue;
            cells.add(key);
            // Which side of the panel is decided against the track when the seat is placed
            candidates.push(q.x, q.y, q.z);
            panelNormals.set(candidates.length / 3 - 1, [n.x / len, n.z / len]);
          }
          return;
        }
        if (ny < 0.8) return;
        upTris++;
        const area = len / 2;
        // A raked face (a stand modelled as a slope) holds people whatever its size; of the level ones, thin steps
        // and small seat pans do, wide flat faces (decks, roofs, concourses) do not
        const raked = ny < 0.96;
        const longest = Math.max(e1.length(), e2.length(), c.distanceTo(b));
        if (!raked && area > 1.5 && (2 * area) / longest > 1.6) return;
        thinTris++;
        // Rows on a rake: across the slope every 0.8 m (horizontally), the height back on the face's plane
        const sgn = flip ? -1 : 1;
        const nx = (n.x / len) * sgn, nz = (n.z / len) * sgn, nyy = ny;
        const h = Math.hypot(nx, nz);
        const dx = h > 1e-4 ? nx / h : 0, dz = h > 1e-4 ? nz / h : 0;
        let count = area * 1.6;
        count = Math.floor(count) + (random() < count - Math.floor(count) ? 1 : 0);
        for (let i = 0; i < count; i++) {
          let u = random(), v = random();
          if (u + v > 1) { u = 1 - u; v = 1 - v; }
          q.copy(a).addScaledVector(e1, u).addScaledVector(e2, v);
          if (raked && h > 1e-4) {
            const r = q.x * dx + q.z * dz;
            const shift = (Math.round(r / 0.8 - 0.5) + 0.5) * 0.8 - r;
            q.x += dx * shift;
            q.z += dz * shift;
            q.y = a.y - (nx * (q.x - a.x) + nz * (q.z - a.z)) / nyy;
          }
          const key = keyOf(q);
          if (cells.has(key)) continue;
          cells.add(key);
          candidates.push(q.x, q.y, q.z);
        }
      });
    }
    // A random subset when there are more than the circuit may hold
    const total = candidates.length / 3;
    candidateCount = total;
    const order = Array.from({ length: total }, (_, i) => i);
    for (let i = total - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const i of order) {
      if (seats >= MAX_SEATS || flashPoints >= MAX_FLASH_POINTS / 2) break;
      let x = candidates[i * 3], z = candidates[i * 3 + 2];
      const y = candidates[i * 3 + 1];
      let pr = projectYaw(x, z);
      const pn = panelNormals.get(i);
      if (pn) {
        const h = Math.hypot(pn[0], pn[1]) || 1;
        const side = pn[0] * Math.sin(pr.yaw) + pn[1] * Math.cos(pr.yaw) >= 0 ? 1 : -1;
        x += (pn[0] / h) * side * 0.3;
        z += (pn[1] / h) * side * 0.3;
        pr = projectYaw(x, z);
      }
      // Off the road, near enough to watch it, not on a roof high over it
      if (pr.lateral < pr.halfWidth + 2.5 || pr.lateral > 320 || y - pr.trackY > 45) continue;
      if (ownCrowd) {
        push(x, y + 1.2, z, 0, MODE_FLASH_ONLY, SHIRTS[0], 0, 0, FLASH_POINT_RATE);
        flashPoints++;
        continue;
      }
      const shirt = SHIRTS[Math.floor(random() * SHIRTS.length)];
      push(x, y, z, pr.yaw + (random() - 0.5) * 0.3, MODE_SEATED, shirt, random(), random(), 1);
      seats++;
    }
  }

  // Camera flashes on the circuit's own crowd meshes
  if (ownCrowd) {
    let area = 0;
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
    for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      area += n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).length() / 2;
    });
    const perM2 = Math.min(1 / 3, MAX_FLASH_POINTS / Math.max(area, 1));
    const q = new THREE.Vector3();
    for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      if (flashPoints >= MAX_FLASH_POINTS) return;
      e1.subVectors(b, a);
      e2.subVectors(c, a);
      const cnt = (n.crossVectors(e1, e2).length() / 2) * perM2;
      const k = Math.floor(cnt) + (random() < cnt - Math.floor(cnt) ? 1 : 0);
      for (let i = 0; i < k && flashPoints < MAX_FLASH_POINTS; i++) {
        let u = random(), v = random();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        q.copy(a).addScaledVector(e1, u).addScaledVector(e2, v);
        push(q.x, q.y, q.z, 0, MODE_FLASH_ONLY, SHIRTS[0], 0, 0, FLASH_POINT_RATE);
        flashPoints++;
      }
    });
  }

  // Marshals: two at each post, or along the track behind the barriers
  let marshals = 0;
  let posts = 0;
  if (!ownMarshals) {
    const pushMarshal = (x: number, y: number, z: number, yaw: number) => {
      if (marshals >= MAX_MARSHALS) return;
      push(x, y, z, yaw, MODE_MARSHAL, MARSHAL_ORANGE, 2, 0, 0);
      marshals++;
    };
    if (postMeshes.length > 0) {
      // The posts' triangles clustered into posts (marshal-stations.ts), two marshals beside each on the track's side
      for (const post of postsFromMeshes(postMeshes, track)) {
        posts++;
        const fx = Math.sin(post.yaw), fz = Math.cos(post.yaw);
        for (const side of [-1, 1]) pushMarshal(post.x + fx * 2 + fz * side * 1.1, post.y, post.z + fz * 2 - fx * side * 1.1, post.yaw + side * 0.25);
      }
    } else if (ground) {
      for (const st of placedMarshalStations(track, ground)) pushMarshal(st.x, st.y, st.z, st.yaw);
    }
  }

  const count = keep.length;
  return {
    placement: {
      count,
      place: new Float32Array(place),
      look: new Float32Array(look),
      col: new Float32Array(col),
      keep: new Float32Array(keep),
    },
    proxies,
    survey: {
      seats, marshals, flashPoints, ownCrowd, ownMarshals, posts,
      seatMeshes: seatMeshes.length, upTris, thinTris, candidates: candidateCount,
    },
  };
}

export interface Crowds {
  readonly mesh: THREE.Mesh;
  readonly survey: CrowdSurvey;
  setTier(tier: CrowdTier): void;
  /** Per frame: the time, the nearest cars, the night share; re-picks the instances round the camera now and then */
  update(nowMs: number, camera: THREE.Camera, cars: readonly THREE.Vector3[], nightShare: number): void;
  dispose(): void;
}

/** `?crowds=off` leaves the crowd out (A/B measuring) */
export function crowdsRequested(): boolean {
  if (typeof window === "undefined") return true;
  return new URLSearchParams(window.location.search).get("crowds") !== "off";
}

export function createCrowds(
  root: THREE.Object3D,
  track: BuiltTrackData,
  ground: GroundQuery | null,
  seed: number
): Crowds | null {
  const { placement, proxies, survey } = placeCrowd(root, track, ground, seed);
  if (placement.count === 0) return null;
  const capacity = Math.min(MAX_CAP, placement.count);
  const figure = buildFigureGeometry();
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = figure.index;
  for (const name of ["position", "normal", "aRig"]) geometry.setAttribute(name, figure.getAttribute(name));
  const aPlace = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const aLook = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const aCol = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  for (const a of [aPlace, aLook, aCol]) a.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aPlace", aPlace);
  geometry.setAttribute("aLook", aLook);
  geometry.setAttribute("aCol", aCol);
  geometry.instanceCount = 0;

  const uniforms = crowdUniforms;
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, name: "LC_Crowd" });
  // (its vertex stage places each spectator: the depth pre-pass leaves it out)
  markMovesVertices(material);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${RIG_GLSL}`)
      .replace(
        "#include <beginnormal_vertex>",
        "vec3 crowdPos; vec3 crowdNrm; crowdRig(crowdPos, crowdNrm);\nvec3 objectNormal = crowdNrm;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif"
      )
      .replace("#include <begin_vertex>", "vec3 transformed = crowdPos;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCrowdColor;\nvarying float vCrowdFlash;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= vCrowdColor;")
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vCrowdFlash * vec3(40.0, 38.0, 35.0);"
      );
  };
  material.customProgramCacheKey = () => "lc-crowd-figure-v1";
  applyNodePatch("crowd-figure", material, uniforms);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "LC_Crowds";
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.layers.set(DETAIL_LAYER);
  mesh.visible = false;
  // For the perf harness and tuning (`?profile` reads it through the scene)
  mesh.userData.crowdUniforms = uniforms;

  let tier: CrowdTier = "off";
  let lastPickMs = -Infinity;
  const lastPickPos = new THREE.Vector3(1e9, 0, 0);
  const lastPickDir = new THREE.Vector3();
  let lastNightOn = false;
  const flashes = crowdFlashesOn();
  const camPos = new THREE.Vector3();
  const camDir = new THREE.Vector3();

  const setProxiesVisible = (visible: boolean) => {
    for (const p of proxies) p.visible = visible;
  };

  const pick = () => {
    if (tier === "off") return;
    const t = TIERS[tier];
    const r2 = t.radius * t.radius;
    const near = t.radius * 0.35;
    let n = 0;
    const P = placement.place, L = placement.look, C = placement.col;
    const dp = aPlace.array as Float32Array, dl = aLook.array as Float32Array, dc = aCol.array as Float32Array;
    // Marshals and flash points first, so the seats never crowd them out of the cap
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < placement.count && n < capacity; i++) {
      const mode = L[i * 4 + 1];
      if ((mode === MODE_SEATED) !== (pass === 1)) continue;
      if (mode === MODE_FLASH_ONLY && !lastNightOn) continue;
      const dx = P[i * 4] - camPos.x, dy = P[i * 4 + 1] - camPos.y, dz = P[i * 4 + 2] - camPos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2);
      // A loose view cone: what is behind the camera beyond a few metres is left out
      if (d > 25 && (dx * camDir.x + dy * camDir.y + dz * camDir.z) / d < -0.35) continue;
      // Seats thin out with the tier and with distance
      if (mode === MODE_SEATED) {
        const fall = d < near ? 1 : 1 - 0.6 * ((d - near) / (t.radius - near));
        if (placement.keep[i] >= t.density * fall) continue;
      }
      for (let k = 0; k < 4; k++) {
        dp[n * 4 + k] = P[i * 4 + k];
        dl[n * 4 + k] = L[i * 4 + k];
        dc[n * 4 + k] = C[i * 4 + k];
      }
      n++;
    }
    geometry.instanceCount = n;
    for (const a of [aPlace, aLook, aCol]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(n, 1) * 4);
      a.needsUpdate = true;
    }
  };

  return {
    mesh,
    survey,
    setTier(next) {
      if (next === tier) return;
      tier = next;
      setProxiesVisible(tier === "off");
      // Shown whenever a tier is on, empty until the first pick, so the scene's shader warm-up compiles it
      mesh.visible = tier !== "off";
      if (tier === "off") geometry.instanceCount = 0;
      lastPickMs = -Infinity;
    },
    update(nowMs, camera, cars, nightShare) {
      if (tier === "off") return;
      uniforms.uCrowdTime.value = (nowMs / 1000) % 3600;
      uniforms.uCrowdNight.value = flashes ? THREE.MathUtils.smoothstep(nightShare, 0.4, 0.9) : 0;
      camera.getWorldPosition(camPos);
      camera.getWorldDirection(camDir);
      // The nearest cars to the camera
      const slots = uniforms.uCrowdCars.value;
      const used: number[] = [];
      for (let s = 0; s < CROWD_CARS; s++) {
        let best = -1, bestD = Infinity;
        for (let i = 0; i < cars.length; i++) {
          if (used.includes(i)) continue;
          const d = cars[i].distanceToSquared(camPos);
          if (d < bestD) { bestD = d; best = i; }
        }
        if (best < 0) slots[s].set(0, -1e4, 0, 0);
        else {
          used.push(best);
          const c = cars[best];
          slots[s].set(c.x, c.y, c.z, 1);
        }
      }
      const nightOn = uniforms.uCrowdNight.value > 0;
      if (
        nightOn !== lastNightOn ||
        nowMs - lastPickMs > 250 ||
        camPos.distanceToSquared(lastPickPos) > 100 ||
        camDir.dot(lastPickDir) < 0.9
      ) {
        lastNightOn = nightOn;
        lastPickMs = nowMs;
        lastPickPos.copy(camPos);
        lastPickDir.copy(camDir);
        pick();
      }
    },
    dispose() {
      setProxiesVisible(true);
      mesh.removeFromParent();
      geometry.dispose();
      figure.dispose();
      material.dispose();
    },
  };
}
