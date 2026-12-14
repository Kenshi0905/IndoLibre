import * as THREE from "three";
import type { BuiltTrackData } from "@/lib/track-data";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { CAR_OFF_S, CAR_ON_S, START_QUIET_S, YELLOW_AHEAD_M, YELLOW_PAST_M, causeOf, type FlagCar, type YellowCause } from "@/lib/sim/mp-flags";
import { clusterTriangles, forEachWorldTriangle, materialNames, ownMarshalPosts, placedMarshalStations, type MarshalStation } from "./marshal-stations";

/*
 * Trackside flag panels: the marshal posts' light panels show what race control shows the drivers. Visual only: the
 * flags themselves (the player's yellow, its penalties, the AI's lift) stay race control's (ai-opponents.ts, mp-flags.ts).
 *
 * Which post shows what is read from the cars as drawn, with race control's own rule (mp-flags.ts `causeOf`: a car
 * stopped, crawling, off or going the wrong way on or beside the road, debounced as it debounces them): every post from
 * YELLOW_AHEAD_M before such a car to YELLOW_PAST_M past it shows yellow, double yellow (flashing) for a car stopped or
 * going the wrong way; once a post's yellow goes, it shows green for GREEN_S. Under the Virtual Safety Car every post
 * flashes yellow. The blue flag: the post ahead of the player flashes blue while race control shows the player blue.
 *
 * Where: a circuit whose model has marshal light panels (LIGHT_RE) lights those, an additive glow drawn over the
 * model's own faces (one draw, nothing when every panel is dark). Elsewhere a small LED panel on a pole beside each
 * marshal post of the model, or along the lap behind the barriers (marshal-stations.ts): two draws.
 *
 * `?flagpanels=off` leaves them out; `?flagdemo=yellow|double|green|blue` shows that flag on the posts near the player
 * (for looking at them, nothing else changes).
 */

/** The model's own marshal lights, checked on each circuit's model: Norisring's, the Sachsenring's and Istanbul's */
const LIGHT_RE = /^yellowflagmonitor_lites$|^fiadigiflag$|^lg_marshal_light_a$/i;
/** Green shown after a post's yellow ends (s) */
const GREEN_S = 8;
/** The flags are judged this often (s) */
const JUDGE_EVERY_S = 0.2;
/** A flashing panel's rate (Hz) */
const FLASH_HZ = 1.6;
/** The blue flag shows on the first post ahead of the player within this (m) */
const BLUE_AHEAD_M = 300;
/** Panel size (m), its height above the ground (its centre), and how far toward the track from the station */
const PANEL_W = 1.0;
const PANEL_H = 0.7;
const PANEL_Y = 2.6;
/** A panel stands this far behind the barrier, or this far past the road's edge without one, at most this far out (m) */
const PANEL_BEHIND_WALL_M = 1.2;
const PANEL_EDGE_M = 5;
const PANEL_MAX_OUT_M = 10;
/** Panels on one side of the road at least this far apart along it (m) */
const PANEL_SPACING_M = 60;
/** Fewer of the model's own posts than this: the panels go along the lap */
const MIN_OWN_POSTS = 4;

const Shown = { Off: 0, Green: 1, Yellow: 2, Double: 3, Blue: 4 } as const;
type Shown = (typeof Shown)[keyof typeof Shown];

/** Linear colours, bright enough to bloom (the panels are lit LEDs, unlit by the scene) */
const COLOURS: Record<Shown, readonly [number, number, number]> = {
  [Shown.Off]: [0.012, 0.012, 0.014],
  [Shown.Green]: [0.15, 2.4, 0.35],
  [Shown.Yellow]: [2.4, 1.45, 0.02],
  [Shown.Double]: [2.4, 1.45, 0.02],
  [Shown.Blue]: [0.1, 0.55, 3.2],
};

export interface FlagCarPose {
  id: string;
  x: number;
  z: number;
  /** Lap position hint (m) */
  s: number;
  speedMs: number;
  vx: number;
  vz: number;
  /** Still racing (not finished) */
  racing: boolean;
  hazard: boolean;
}

export interface FlagPanelInput {
  /** The race is on (lights out, the player not yet flagged) */
  racing: boolean;
  vsc: boolean;
  /** Race control shows the player the blue flag */
  blue: boolean;
  playerS: number;
  cars: readonly FlagCarPose[];
}

export interface FlagPanels {
  readonly group: THREE.Group;
  /** How many posts show flags, and whether they are the model's own lights */
  readonly survey: { stations: number; ownLights: boolean; ownPosts: boolean; at: string[] };
  update(dtS: number, nowS: number, input: FlagPanelInput | null): void;
  dispose(): void;
}

export function flagPanelsRequested(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("flagpanels") !== "off";
}

function demoFlag(): Shown | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("flagdemo");
  return v === "yellow" ? Shown.Yellow : v === "double" ? Shown.Double : v === "green" ? Shown.Green : v === "blue" ? Shown.Blue : null;
}

/** Distance from `from` forward to `to` around a lap of `L` (m), in (-L/2, L/2] */
function aheadM(from: number, to: number, L: number): number {
  return ((((to - from) % L) + L * 1.5) % L) - L / 2;
}

/** What the panels draw: the model's lights glowing, or LED panels on poles */
interface Drawn {
  meshes: THREE.Object3D[];
  /** Writes station `i`'s colour; `commit` once after a frame's writes */
  set(i: number, rgb: readonly [number, number, number]): void;
  commit(anyLit: boolean): void;
  dispose(): void;
}

/** The model's marshal lights: their triangles copied into one mesh with a colour per post, added over the originals */
function ownLights(root: THREE.Object3D, track: BuiltTrackData): { stations: MarshalStation[]; drawn: Drawn } | null {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry && materialNames(m).some((n) => LIGHT_RE.test(n))) meshes.push(m);
  });
  if (meshes.length === 0) return null;
  const clusters = clusterTriangles(meshes, 6);
  // Each mesh's world triangles, in forEachWorldTriangle's order
  const worldTris: Float32Array[] = meshes.map((mesh) => {
    const out: number[] = [];
    forEachWorldTriangle(mesh, (a, b, c, flip) => {
      if (flip) out.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
      else out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    });
    return new Float32Array(out);
  });
  const stations: MarshalStation[] = [];
  const pos: number[] = [];
  const nrm: number[] = [];
  const owner: number[] = [];
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
  for (const c of clusters) {
    const proj = track.projectWorldToTrack(c.x, c.z);
    if (Math.abs(proj.lateralOffset) > 120) continue;
    const sp = proj.sample.position;
    const index = stations.length;
    stations.push({
      x: c.x, y: c.minY, z: c.z, topY: c.maxY, s: proj.s,
      yaw: Math.atan2(sp.x - c.x, sp.z - c.z),
      lateralM: Math.abs(proj.lateralOffset),
      side: proj.lateralOffset >= 0 ? 1 : -1,
      own: true,
    });
    for (const [mi, ti] of c.tris) {
      const t = worldTris[mi];
      const o = ti * 9;
      e1.set(t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]);
      e2.set(t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]);
      n.crossVectors(e1, e2);
      if (n.lengthSq() < 1e-12) continue;
      n.normalize();
      // A few millimetres off the face, so the glow is never under it
      for (let v = 0; v < 3; v++) {
        pos.push(t[o + v * 3] + n.x * 0.004, t[o + v * 3 + 1] + n.y * 0.004, t[o + v * 3 + 2] + n.z * 0.004);
        nrm.push(n.x, n.y, n.z);
        owner.push(index);
      }
    }
  }
  if (stations.length === 0 || pos.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  const colour = new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3);
  colour.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colour);
  geometry.computeBoundingSphere();
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  material.name = "lc-flag-lights";
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "FlagLights";
  mesh.frustumCulled = false;
  mesh.visible = false;
  // Where each station's vertices are, for its colour writes
  const ranges: [number, number][] = stations.map(() => [Infinity, -1]);
  owner.forEach((s, v) => {
    const r = ranges[s];
    r[0] = Math.min(r[0], v);
    r[1] = Math.max(r[1], v);
  });
  const arr = colour.array as Float32Array;
  return {
    stations,
    drawn: {
      meshes: [mesh],
      set(i, rgb) {
        const [a, b] = ranges[i];
        // Off adds nothing: the model's own panel shows as it is
        const k = rgb === COLOURS[Shown.Off] ? 0 : 1;
        for (let v = a; v <= b; v++) {
          arr[v * 3] = rgb[0] * k;
          arr[v * 3 + 1] = rgb[1] * k;
          arr[v * 3 + 2] = rgb[2] * k;
        }
      },
      commit(anyLit) {
        colour.needsUpdate = true;
        mesh.visible = anyLit;
      },
      dispose() {
        geometry.dispose();
        material.dispose();
      },
    },
  };
}

/**
 * Where a station's panel stands: at its lap distance, on its side of the road, just behind the barrier (or a few
 * metres past the edge where the barrier is far or unknown), never on the tarmac; null when there is no ground there
 */
function panelSpot(st: MarshalStation, track: BuiltTrackData, ground: GroundQuery | null): THREE.Vector3 | null {
  const sp = track.getSampleAtDistance(st.s);
  const edge = sp.width / 2;
  const wall = st.side > 0 ? sp.wallRightM : sp.wallLeftM;
  let off = Math.min(wall !== undefined && wall > edge ? wall + PANEL_BEHIND_WALL_M : edge + PANEL_EDGE_M, edge + PANEL_MAX_OUT_M);
  for (let tries = 0; tries < 4; tries++, off += 2) {
    const x = sp.position.x + sp.binormal.x * off * st.side;
    const z = sp.position.z + sp.binormal.z * off * st.side;
    if (!ground) return new THREE.Vector3(x, sp.position.y, z);
    if (!ground.query(x, z, sp.position.y + 6, _hit) || _hit.source === "flat") return null;
    if (_hit.surface !== "road") return new THREE.Vector3(x, _hit.height, z);
  }
  return null;
}
const _hit = createGroundHit();

/** LED panels on poles at the stations, each facing the cars coming up to it */
function poledPanels(stations: MarshalStation[], spots: THREE.Vector3[], track: BuiltTrackData): Drawn {
  const count = stations.length;
  const face = new THREE.PlaneGeometry(PANEL_W, PANEL_H);
  // The housing (a dark box behind the face) and the pole, one geometry
  const housing = new THREE.BoxGeometry(PANEL_W + 0.1, PANEL_H + 0.1, 0.08).translate(0, 0, -0.045);
  const pole = new THREE.CylinderGeometry(0.035, 0.035, PANEL_Y, 6).translate(0, -PANEL_Y / 2, -0.09);
  const frameGeo = mergeGeometries([housing, pole]);
  housing.dispose();
  pole.dispose();
  const faceMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  faceMat.name = "lc-flag-panel";
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.6, metalness: 0.2 });
  frameMat.name = "lc-flag-panel-frame";
  const faces = new THREE.InstancedMesh(face, faceMat, count);
  const frames = new THREE.InstancedMesh(frameGeo, frameMat, count);
  faces.name = "FlagPanels";
  frames.name = "FlagPanelFrames";
  frames.castShadow = true;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0);
  stations.forEach((st, i) => {
    // Facing the cars coming: the track 40 m before it
    const spot = spots[i];
    const back = track.getSampleAtDistance((st.s - 40 + track.totalLengthM) % track.totalLengthM).position;
    q.setFromAxisAngle(up, Math.atan2(back.x - spot.x, back.z - spot.z));
    p.set(spot.x, spot.y + PANEL_Y, spot.z);
    m.compose(p, q, one);
    faces.setMatrixAt(i, m);
    frames.setMatrixAt(i, m);
    faces.setColorAt(i, new THREE.Color(...COLOURS[Shown.Off]));
  });
  faces.instanceMatrix.needsUpdate = true;
  frames.instanceMatrix.needsUpdate = true;
  faces.computeBoundingSphere();
  frames.computeBoundingSphere();
  const colours = faces.instanceColor!;
  colours.setUsage(THREE.DynamicDrawUsage);
  const arr = colours.array as Float32Array;
  return {
    meshes: [frames, faces],
    set(i, rgb) {
      arr[i * 3] = rgb[0];
      arr[i * 3 + 1] = rgb[1];
      arr[i * 3 + 2] = rgb[2];
    },
    commit() {
      colours.needsUpdate = true;
    },
    dispose() {
      face.dispose();
      frameGeo.dispose();
      faceMat.dispose();
      frameMat.dispose();
      faces.dispose();
      frames.dispose();
    },
  };
}

/** Joins non-indexed copies of the geometries' positions and normals (the frame: a box and a pole) */
function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  for (const g of geos) {
    const flat = g.index ? g.toNonIndexed() : g;
    const p = flat.getAttribute("position");
    const n = flat.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nrm.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    if (flat !== g) flat.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  return out;
}

/** One car's incident, debounced as race control debounces it (mp-flags.ts) */
interface CarState {
  causeS: number;
  clearS: number;
  on: boolean;
  cause: YellowCause | null;
  s: number;
}

export function createFlagPanels(root: THREE.Object3D, track: BuiltTrackData, ground: GroundQuery | null): FlagPanels | null {
  const lights = ownLights(root, track);
  let stations: MarshalStation[];
  let drawn: Drawn;
  if (lights) {
    stations = lights.stations;
    drawn = lights.drawn;
  } else {
    stations = ownMarshalPosts(root, track);
    // A model with a post or two (a lone hut) gets the panels along the lap instead
    if (stations.length < MIN_OWN_POSTS && ground) stations = placedMarshalStations(track, ground);
    // Each station's panel near the road (a station with no ground for it goes, and so does one within
    // PANEL_SPACING_M of another on its side)
    const spots: THREE.Vector3[] = [];
    const kept: MarshalStation[] = [];
    for (const st of [...stations].sort((a, b) => a.s - b.s)) {
      if (kept.some((k) => k.side === st.side && Math.abs(aheadM(k.s, st.s, track.totalLengthM)) < PANEL_SPACING_M)) continue;
      const spot = panelSpot(st, track, ground);
      if (!spot) continue;
      kept.push(st);
      spots.push(spot);
    }
    stations = kept;
    if (stations.length === 0) return null;
    drawn = poledPanels(stations, spots, track);
  }
  const group = new THREE.Group();
  group.name = "FlagPanels";
  for (const m of drawn.meshes) group.add(m);

  const L = track.totalLengthM;
  const cars = new Map<string, CarState>();
  const shown = new Uint8Array(stations.length);
  const greenUntil = new Float64Array(stations.length);
  const wasYellow = new Uint8Array(stations.length);
  const flagCar: FlagCar = { id: "", s: 0, latM: 0, halfWidthM: 0, speedMs: 0, alongMs: 0, hazard: false, racing: true, distM: 0 };
  const demo = demoFlag();
  let judgeS = 0;
  let racingS = 0;
  let lastFlash = -1;
  let dirty = true;

  const judge = (dtS: number, nowS: number, input: FlagPanelInput | null) => {
    const zones: { s: number; double: boolean }[] = [];
    const racing = input?.racing === true;
    racingS = racing ? racingS + dtS : 0;
    const quiet = !racing || racingS < START_QUIET_S;
    if (input && !quiet) {
      const seen = new Set<string>();
      for (const c of input.cars) {
        seen.add(c.id);
        let st = cars.get(c.id);
        if (!st) cars.set(c.id, (st = { causeS: 0, clearS: 0, on: false, cause: null, s: 0 }));
        const proj = track.projectWorldToTrack(c.x, c.z, c.s);
        if (!Number.isFinite(proj.s)) continue;
        const t = proj.sample.tangent;
        const tLen = Math.hypot(t.x, t.z) || 1;
        flagCar.id = c.id;
        flagCar.s = proj.s;
        flagCar.latM = proj.lateralOffset;
        flagCar.halfWidthM = proj.sample.width / 2;
        flagCar.speedMs = c.speedMs;
        flagCar.alongMs = (c.vx * t.x + c.vz * t.z) / tLen;
        flagCar.hazard = c.hazard;
        flagCar.racing = c.racing;
        const cause = causeOf(flagCar);
        if (cause) {
          st.causeS += dtS;
          st.clearS = 0;
          st.cause = cause;
          st.s = proj.s;
          if (st.causeS >= CAR_ON_S) st.on = true;
        } else {
          st.clearS += dtS;
          st.causeS = 0;
          if (st.clearS >= CAR_OFF_S || !c.racing) st.on = false;
        }
        if (st.on && st.cause) zones.push({ s: st.s, double: st.cause === "stopped" || st.cause === "wrong_way" });
      }
      for (const id of cars.keys()) if (!seen.has(id)) cars.delete(id);
    } else cars.clear();

    // The blue flag's post: the first ahead of the player
    let bluePost = -1;
    if (input?.blue && !quiet) {
      let best = BLUE_AHEAD_M;
      stations.forEach((st, i) => {
        const d = aheadM(input.playerS, st.s, L);
        if (d >= 0 && d < best) { best = d; bluePost = i; }
      });
    }
    for (let i = 0; i < stations.length; i++) {
      const s = stations[i].s;
      let flag: Shown = Shown.Off;
      if (input?.vsc && racing) flag = Shown.Double;
      else {
        for (const z of zones) {
          const d = aheadM(s, z.s, L);
          if (d <= YELLOW_AHEAD_M && d >= -YELLOW_PAST_M) flag = Math.max(flag, z.double ? Shown.Double : Shown.Yellow) as Shown;
        }
      }
      const yellow = flag === Shown.Yellow || flag === Shown.Double;
      if (!yellow && wasYellow[i] && racing) greenUntil[i] = nowS + GREEN_S;
      wasYellow[i] = yellow ? 1 : 0;
      if (flag === Shown.Off && i === bluePost) flag = Shown.Blue;
      if (flag === Shown.Off && nowS < greenUntil[i]) flag = Shown.Green;
      if (demo !== null && input && Math.abs(aheadM(input.playerS, s, L)) < 600) flag = demo;
      if (shown[i] !== flag) {
        shown[i] = flag;
        dirty = true;
      }
    }
  };

  return {
    group,
    survey: {
      stations: stations.length,
      ownLights: lights !== null,
      ownPosts: !lights && stations.some((s) => s.own),
      at: stations.map((st) => `${Math.round(st.s)}m ${st.side > 0 ? "R" : "L"}${Math.round(st.lateralM)}`),
    },
    update(dtS, nowS, input) {
      judgeS += dtS;
      if (judgeS >= JUDGE_EVERY_S) {
        judge(judgeS, nowS, input);
        judgeS = 0;
      }
      // Flashing panels change with the flash's phase
      const flash = Math.floor(nowS * FLASH_HZ * 2) % 2;
      let flashing = false;
      for (let i = 0; i < shown.length && !flashing; i++) flashing = shown[i] === Shown.Double || shown[i] === Shown.Blue;
      if (!dirty && !(flashing && flash !== lastFlash)) return;
      dirty = false;
      lastFlash = flash;
      let anyLit = false;
      for (let i = 0; i < shown.length; i++) {
        const f = shown[i] as Shown;
        const dark = (f === Shown.Double || f === Shown.Blue) && flash === 1;
        drawn.set(i, COLOURS[dark ? Shown.Off : f]);
        if (f !== Shown.Off) anyLit = true;
      }
      drawn.commit(anyLit);
    },
    dispose() {
      group.removeFromParent();
      drawn.dispose();
    },
  };
}
