// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  SphereGeometry,
  type Scene,
} from 'three';
import type { XYZ } from './geo-projection';

interface TrafficGraph {
  nodes: Record<string, XYZ>;
  edges: { a: string; b: string; oneway: boolean; width: number }[];
}

const LIMIT = 18;
const RANGE = 410;
const CELL = 256;

const carPaint = [0xf1f2ef, 0xb9bec5, 0x6a7583, 0xb12930, 0x265586, 0xd8ccac, 0x273039, 0x1e787b].map(c => new Color(c));
const autoPaint = [0x14634d, 0x187754, 0x17212a].map(c => new Color(c));

/** Three original silhouettes, nose down local -Z. One instanced draw per
 * type, including the trim, hubs and glass. A paint mask keeps the white
 * plates, yellow hoods, lamps and tyres independent of each actor's paint. */
function vehicle(kind: number) {
  const xyz: number[] = [], rgb: number[] = [], paint: number[] = [];
  const tint = new Color();
  const box = new BoxGeometry().toNonIndexed();
  const wheel = new CylinderGeometry(1, 1, 1, 16).rotateZ(Math.PI / 2).toNonIndexed();
  const body = -1, tyre = 0x181b20, glass = 0x253945, trim = 0x252930, silver = 0xb3bcc0;
  function vertex(colour: number, x: number, y: number, z: number) {
    tint.setHex(colour === body ? 0xffffff : colour);
    xyz.push(x, y, z);
    rgb.push(tint.r, tint.g, tint.b);
    paint.push(Number(colour === body));
  }
  function part(colour: number, x: number, y: number, z: number, w: number, h: number, l: number,
                shape = box, lean = 0) {
    const p = shape.attributes.position;
    for (let i = 0; i < p.count; i++)
      vertex(colour, x + w*p.getX(i), y + h*p.getY(i), z + l*p.getZ(i) + lean*p.getY(i));
  }

  // Connect chamfered cross-sections at the bumper, cowl, pillars and boot.
  // A positive inset makes a narrower roof than sill.
  type Station = [z: number, halfWidth: number, bottom: number, top: number, inset?: number];
  function shell(colour: number, ...stations: Station[]) {
    const rings = stations.map(([z,w,b,t,inset=0]) => {
      const bevel = Math.min(.075,(t-b)*.26), r = w-inset;
      return [[-w+bevel,b,z],[w-bevel,b,z],[w,b+bevel,z],[r,t-bevel,z],
        [r-bevel,t,z],[-r+bevel,t,z],[-r,t-bevel,z],[-w,b+bevel,z]];
    });
    function triangle(a: number[], b: number[], c: number[]) {
      for (const p of [a,b,c]) vertex(colour,p[0],p[1],p[2]);
    }
    for (let j=1;j<rings.length;j++) {
      const a = rings[j-1], b = rings[j];
      for (let k=0;k<8;k++) {
        const n = (k+1)%8;
        triangle(a[k],a[n],b[n]);
        triangle(a[k],b[n],b[k]);
      }
    }
    const front = rings[0], back = rings[rings.length-1];
    for (let k=1;k<7;k++) {
      triangle(front[0],front[k+1],front[k]);
      triangle(back[0],back[k],back[k+1]);
    }
  }
  function axle(z: number, radius: number, halfTrack: number) {
    for (const side of halfTrack ? [-1,1] : [0]) {
      const x = side*halfTrack;
      part(tyre,x,radius,z,.205,radius,radius,wheel);
      part(silver,x,radius,z,.218,radius*.59,radius*.59,wheel);
      part(trim,x,radius,z,.224,radius*.32,radius*.32,wheel);
    }
  }
  if (kind === 2) {
    // Three-wheeler with exposed front fork, step-through passenger bay,
    // bench, vinyl hood and rear window. Avoid a fourth wheel or solid doors.
    const yellow = 0xf1b62c;
    shell(body,[-1.17,.34,.52,.75],[-.85,.61,.34,.97],[-.57,.65,.31,.98]);
    part(trim,0,.37,.25,1.25,.14,1.81);
    part(body,0,.68,1.06,1.35,.71,.42);
    part(body,0,.47,.67,1.35,.31,.42);
    part(tyre,0,.65,.62,1.17,.12,.44);
    part(trim,0,.88,.81,1.17,.5,.12);
    part(tyre,0,.65,-.26,.57,.14,.41);
    part(trim,0,.86,-.09,.57,.44,.09);
    part(trim,0,.96,-.58,.68,.05,.055);
    // A seated driver is visible through the open sides of the rickshaw.
    const round = new SphereGeometry(1,8,5).toNonIndexed();
    part(0x9baba7,0,.96,-.275,.215,.295,.148,round);
    part(0x744a34,0,1.35,-.29,.111,.149,.125,round);
    part(0x282522,0,1.424,-.278,.116,.091,.13,round);
    round.dispose();
    part(yellow,0,1.36,1.19,1.32,.8,.12);
    part(glass,0,1.41,1.26,.93,.41,.025);
    part(glass,0,1.34,-.76,1.15,.77,.055,box,.28);
    shell(yellow,[-.82,.57,1.67,1.78],[-.55,.69,1.66,1.9],[1.05,.69,1.66,1.9],[1.29,.64,1.66,1.77]);
    for (const s of [-1,1]) {
      part(yellow,s*.59,1.34,-.76,.065,.79,.07,box,.28);
      part(trim,s*.62,1.05,.03,.047,1.25,.054);
      part(yellow,s*.63,1.37,1.03,.066,.7,.31);
      part(silver,s*.11,.49,-1.05,.04,.55,.045,box,.1);
      part(0xf8eed0,s*.24,.68,-1.18,.15,.15,.04);
      part(0xda3122,s*.55,.71,1.28,.15,.23,.04);
      part(trim,s*.73,1.17,-.75,.16,.11,.08);
      part(0x9baba7,s*.178,1.039,-.445,.089,.191,.083,box,.263);
    }
    part(yellow,0,.56,1.28,.36,.14,.035);
    part(trim,0,.354,1.28,1.34,.081,.088);
    axle(-1.045,.245,0);
    axle(.81,.255,.607);
  } else {
    const sedan = kind === 1, nose = sedan ? -2.18 : -1.85, tail = -nose;
    const roof = sedan ? 1.43 : 1.55, rear = sedan ? 1.12 : 1.4;
    shell(body,[nose,.733,.275,.71],[nose+.22,.855,.245,.81],[-.91,.865,.24,.94],
      [1.05,.87,.24,1.02],[tail-.18,.845,.27,1.01],[tail,.785,.32,.925]);
    shell(glass,[-1.06,.803,.9,.94],[-.37,.784,.94,roof,.103],
      [rear-.33,.79,.956,roof,.106],[sedan ? 1.65 : 1.74,.795,.96,1.026]);
    shell(body,[-.43,.666,roof-.032,roof+.018],[0,.687,roof-.031,roof+.072],
      [rear-.28,.672,roof-.036,roof+.026]);
    part(trim,0,.465,nose,.97,.21,.046);
    part(trim,0,.341,nose-.006,1.33,.067,.055);
    part(silver,0,.633,nose,1.08,.041,.038);
    part(trim,0,.362,tail,1.44,.085,.041);
    for (const z of [nose-.032,tail+.018]) part(0xf1f1e4,0,.523,z,.445,.12,.024);
    for (const s of [-1,1]) {
      part(0xfff5cf,s*.581,.647,nose-.004,.305,.136,.036);
      part(0xda3026,s*.602,.793,tail,.339,.166,.038);
      part(0xffa348,s*.711,.829,tail+.021,.087,.06,.01);
      part(trim,s*.851,1.025,-.687,.213,.112,.147);
      for (const z of [-.05,.88]) part(silver,s*.87,.834,z,.018,.04,.17);
      part(trim,s*.741,(roof+.94)/2,.24,.154,roof-.94,.095);
      part(body,s*.713,(roof+.966)/2,-.731,.094,roof-.943,.077,box,.666);
      part(body,s*.725,(roof+.985)/2,(rear-.3+(sedan?1.63:1.73))/2,
        .158,roof-.976,.138,box,rear-(sedan?1.93:2.03));
      part(trim,s*.849,.337,.03,.053,.074,1.84);
    }
    axle(sedan ? -1.32 : -1.205,.305,.815);
    axle(sedan ? 1.36 : 1.176,.305,.815);
  }
  box.dispose();
  wheel.dispose();
  const result = new BufferGeometry();
  result.setAttribute('position', new Float32BufferAttribute(xyz,3));
  result.setAttribute('color', new Float32BufferAttribute(rgb,3));
  result.setAttribute('paintMask', new Float32BufferAttribute(paint,1));
  result.computeVertexNormals();
  return result;
}

interface Lane {
  start: XYZ;
  end: XYZ;
  from: string;
  to: string;
  dx: number;
  dz: number;
  slope: number;
  length: number;
  offset: number;
}
interface Slot {
  lane: Lane;
  distance: number;
  key: number;
}
interface Actor extends XYZ {
  lane: Lane;
  distance: number;
  previous: Lane;
  next?: Lane;
  kind: number;
  paint: Color;
  cruise: number;
  speed: number;
  slope: number;
  dx: number;
  dz: number;
}

// Reuse only edge numbers. Directed lanes, active cars and RNG state
// belong to the new drive. Replacing the graph frees its spatial index.
const trafficIndices = new WeakMap<TrafficGraph, Map<number, number[]>>();
function lanesFor(graph: TrafficGraph) {
  // Index the whole city by edge number only. Allocate directed lanes and
  // spawn slots just for the driver's neighbourhood, once per crossed cell.
  const cached = trafficIndices.get(graph);
  const cells = cached ?? new Map<number, number[]>(), exits = new Map<string, Lane[]>();
  const candidates: Slot[] = [];
  const included = new Set<number>();
  let centre = NaN;
  function index(i: number) {
    const {a,b,width,oneway} = graph.edges[i];
    const p = graph.nodes[a], q = graph.nodes[b];
    if (width < (oneway ? 3.5 : 5) || !p || !q) return;
    const x = q.x-p.x, z = q.z-p.z;
    const n = Math.max(1,Math.ceil(Math.max(Math.abs(x),Math.abs(z))/CELL));
    let last = NaN;
    for (let k=0;k<=n;k++) {
      const key = Math.floor((p.x+x*k/n)/CELL)*65536 + Math.floor((p.z+z*k/n)/CELL);
      if (key === last) continue;
      if (!cells.has(key)) cells.set(key,[]);
      cells.get(key)!.push(i);
      last = key;
    }
  }
  // The city has over 100,000 edges. Cosmetic traffic can wait a few
  // frames instead of blocking the first playable frame on a full scan.
  let cursor = cached ? graph.edges.length : 0;
  function ready() {
    if (cursor === graph.edges.length) return true;
    const end = Math.min(cursor+2600,graph.edges.length);
    while (cursor<end) index(cursor++);
    if (cursor === graph.edges.length) trafficIndices.set(graph,cells);
    return cursor===graph.edges.length;
  }
  function add(from: string, to: string, offset: number) {
    const start = graph.nodes[from],
      end = graph.nodes[to];
    if (!start || !end) return;
    const x = end.x - start.x,
      z = end.z - start.z,
      length = Math.hypot(x, z);
    if (!(length >= 0.5)) return;
    const lane = {
      start,
      end,
      from,
      to,
      length,
      offset,
      dx: x / length,
      dz: z / length,
      slope: (end.y - start.y) / length,
    };
    if (!exits.has(from)) exits.set(from, []);
    exits.get(from)!.push(lane);
    const n = Math.ceil(length / 65);
    for (let i = 0; i < n; i++) {
      const distance = ((i + 0.5) * length) / n;
      const sx = start.x + distance * lane.dx,
        sz = start.z + distance * lane.dz;
      const key =
        (Math.imul(Math.round(sx * 10), 73856093) ^
          Math.imul(Math.round(sz * 10), 19349663) ^
          (to < from ? 0x596d29fa : 0)) >>>
        0;
      candidates.push({ lane, distance, key });
    }
  }
  function refresh(player: XYZ) {
    const cx = Math.floor(player.x/CELL), cz = Math.floor(player.z/CELL);
    if (centre === cx*65536+cz) return;
    centre = cx*65536+cz;
    exits.clear();
    included.clear();
    candidates.length = 0;
    for (let x=cx-2;x<=cx+2;x++) for (let z=cz-2;z<=cz+2;z++) {
      const ids = cells.get(x*65536+z);
      if (!ids) continue;
      for (const id of ids) {
        if (included.has(id)) continue;
        included.add(id);
        const {a,b,width,oneway} = graph.edges[id];
        const offset = oneway && width < 6 ? 0 : Math.min(width/4,2.25);
        add(a,b,offset);
        if (!oneway) add(b,a,offset);
      }
    }
    candidates.sort((a,b) => a.key-b.key);
  }
  function onward(lane: Lane) {
    let best: Lane | undefined,
      score = -0.65;
    for (const candidate of exits.get(lane.to) ?? []) {
      const dot = lane.dx * candidate.dx + lane.dz * candidate.dz;
      if (candidate.to !== lane.from && dot > score) {
        score = dot;
        best = candidate;
      }
    }
    return best;
  }
  return { ready, refresh, candidates, onward };
}

function place(a: Actor) {
  const { lane, distance } = a;
  const start = distance < lane.length / 2;
  const other = start ? a.previous : (a.next ?? lane);
  const blend = 0.5 * Math.max(0, 1 - Math.min(distance, lane.length - distance) / Math.min(6, lane.length / 2));
  // In east/south coordinates the left normal is (dz, -dx). Blend each
  // junction from both sides, so crossing a vertex preserves position and yaw.
  const ox = lane.dz * lane.offset * (1 - blend) + other.dz * other.offset * blend;
  const oz = lane.dx * lane.offset * (1 - blend) + other.dx * other.offset * blend;
  a.x = lane.start.x + lane.dx * distance + ox;
  a.y = lane.start.y + lane.slope * distance + 0.012;
  a.slope = lane.slope*(1-blend)+other.slope*blend;
  a.z = lane.start.z + lane.dz * distance - oz;
  const dx = lane.dx * (1 - blend) + other.dx * blend;
  const dz = lane.dz * (1 - blend) + other.dz * blend;
  const length = Math.hypot(dx, dz);
  a.dx = dx / length;
  a.dz = dz / length;
}

/** Decorative traffic only. The driving worker receives no actors or controls. */
export function createTraffic(scene: Scene, graph: TrafficGraph) {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.48 });
  // Dither silhouettes out before they reach the playable foreground.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float paintMask;\n' + shader.vertexShader.replace(
      '#include <color_vertex>',
      '#include <color_vertex>\n vColor.rgb = mix(color.rgb, vColor.rgb, paintMask);',
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <alphatest_fragment>',
      `
      #include <alphatest_fragment>
      float trafficD = length(vViewPosition);
      float coverage = smoothstep(6., 13., trafficD) * (1. - smoothstep(330., 400., trafficD));
      if (coverage <= fract(dot(gl_FragCoord.xy, vec2(.754877666, .569840296)))) discard;
    `,
    );
  };
  const meshes = [0, 1, 2].map((kind) => {
    const mesh = new InstancedMesh(vehicle(kind), material, LIMIT);
    mesh.setColorAt(0,carPaint[0]);
    mesh.name = ['Traffic_Hatch', 'Traffic_Sedan', 'Traffic_Auto'][kind];
    mesh.count = 0;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  });
  let network: ReturnType<typeof lanesFor> | undefined;
  const actors: Actor[] = [],
    matrix = new Matrix4();
  let last = NaN,
    spawnAt = 0,
    closed = false;

  function seed(player: XYZ, limit: number) {
    const near = actors.length ? 145 : 55;
    for (const { key, lane, distance } of network!.candidates) {
      if (actors.length >= limit) break;
      const x = lane.start.x+lane.dx*distance+lane.dz*lane.offset;
      const z = lane.start.z+lane.dz*distance-lane.dx*lane.offset;
      const range2 = (x-player.x)**2+(z-player.z)**2;
      if (range2 < near**2 || range2 > (RANGE-40)**2) continue;
      const next = network!.onward(lane);
      if (!next && lane.length-distance < 40) continue;
      let crowded = false;
      for (const a of actors) if ((a.x-x)**2+(a.z-z)**2 < 32**2) { crowded = true; break; }
      if (crowded) continue;
      const kind = key%3, palette = kind === 2 ? autoPaint : carPaint;
      const cruise = (kind === 2 ? 5.8 : 7.1)+(key%38)/10;
      const actor: Actor = {
        x: 0,
        y: 0,
        z: 0,
        dx: 0,
        dz: 0,
        lane,
        distance,
        previous: lane,
        next, kind, cruise, speed: cruise, slope: lane.slope,
        paint: palette[(key>>>8)%palette.length],
      };
      place(actor);
      actors.push(actor);
    }
  }

  return {
    update(timeMs: number, player: XYZ, origin: XYZ, density: number) {
      if (closed) return;
      for (const mesh of meshes) mesh.count = 0;
      const dt = Number.isFinite(last) ? Math.min(0.2, Math.max(0, (timeMs - last) / 1000)) : 0;
      last = timeMs;
      const limit = Math.round(LIMIT * Math.max(0, Math.min(1, density)));
      if (actors.length > limit) actors.length = limit;
      if (!limit) {
        spawnAt = 0;
        return;
      }
      network ??= lanesFor(graph);
      if (!network.ready()) return;
      network.refresh(player);
      for (let i = actors.length - 1; i >= 0; i--) {
        const a = actors[i];
        // The graph is sampled about every 10 m. Use physical following
        // distance across segment seams and ignore opposing/elevated lanes.
        let target = a.cruise, gap = Infinity;
        for (const other of actors) {
          if (other === a || Math.abs(other.y-a.y)>2.5 || a.dx*other.dx+a.dz*other.dz<.67) continue;
          const dx = other.x-a.x, dz = other.z-a.z, ahead = dx*a.dx+dz*a.dz;
          if (ahead>0 && ahead<24 && Math.abs(dx*a.dz-dz*a.dx)<1.8) {
            gap = Math.min(gap,Math.max(0,ahead-5.4));
            target = Math.min(target, gap*.76);
          }
        }
        if (a.next && a.lane.dx*a.next.dx+a.lane.dz*a.next.dz < .8)
          target = Math.min(target,4.1+.42*(a.lane.length-a.distance));
        a.speed += Math.max(-5*dt,Math.min(2.2*dt,target-a.speed));
        a.distance += Math.min(gap,a.speed*dt);
        while (a.distance >= a.lane.length && a.next) {
          a.distance -= a.lane.length;
          a.previous = a.lane;
          a.lane = a.next;
          a.next = network.onward(a.lane);
        }
        place(a);
        if (a.distance >= a.lane.length || (a.x-player.x)**2+(a.z-player.z)**2 > RANGE**2) actors.splice(i, 1);
      }
      if (actors.length < limit && timeMs >= spawnAt) {
        seed(player, limit);
        spawnAt = timeMs + 1_000;
      }
      for (const a of actors) {
        const mesh = meshes[a.kind];
        const c = 1 / Math.sqrt(1+a.slope*a.slope),
          s = a.slope * c;
        matrix.set(
          -a.dz,
          -a.dx * s,
          -a.dx * c,
          a.x - origin.x,
          0,
          c,
          -s,
          a.y - origin.y,
          a.dx,
          -a.dz * s,
          -a.dz * c,
          a.z - origin.z,
          0,
          0,
          0,
          1,
        );
        mesh.setColorAt(mesh.count,a.paint);
        mesh.setMatrixAt(mesh.count++, matrix);
      }
      for (const mesh of meshes) if (mesh.count) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor!.needsUpdate = true;
      }
    },
    dispose() {
      closed = true;
      actors.length = 0;
      network = undefined;
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.dispose();
        mesh.geometry.dispose();
      }
      material.dispose();
    },
  };
}
