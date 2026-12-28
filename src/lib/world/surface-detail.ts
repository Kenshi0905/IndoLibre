// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { hdSurface, isHDMap, webSurfacesAvailable } from './hd-material';
import { facadeRanges } from './building-spans';

// All maps use linear channels and hardware mip filtering. A single grain map
// doubles as a roughness map, so rubber-polished tracks also reflect more sky.
type Detail = 'asphalt' | 'aggregate' | 'ground' | 'concrete' | 'ripples';
type Pixel = (u: number, v: number) => [number, number, number];
const shared = new Map<Detail, { texture: T.DataTexture; references: number }>();
const owned = new WeakSet<T.Texture>();
const decorated = new WeakSet<T.Material>();
export const isSurfaceTexture = (tx: T.Texture) => owned.has(tx) || isHDMap(tx);

/** Periodic value noise. Coordinates at either end of a repeat are identical. */
function field(cols: number, rows: number, rand: () => number) {
  const data = Float32Array.from({ length: cols * rows }, () => rand() - 0.5);
  return (u: number, v: number) => {
    const x = u * cols, y = v * rows;
    const i = Math.floor(x), j = Math.floor(y);
    const a = i % cols, b = (i + 1) % cols, c = (j % rows) * cols, d = ((j + 1) % rows) * cols;
    const tx = x - i, ty = y - j;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return (data[c+a] * (1-sx) + data[c+b] * sx) * (1-sy) + (data[d+a] * (1-sx) + data[d+b] * sx) * sy;
  };
}

function sampler(kind: Detail): Pixel {
  let state = 84191;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const macro = field(5, 7, rand), fine = field(31, 37, rand);
  if (kind === 'ripples') {
    // A short wind chop across longer swells. Both directions wrap exactly.
    const wind = field(13, 48, rand);
    return (u, v) => {
      const phase = 2 * Math.PI;
      const nx = 0.065 * fine(u, v) + 0.02 * Math.cos(phase*(7*u + 2*v));
      const ny = 0.114 * wind(u, v) + 0.042 * Math.sin(phase*(3*u + 17*v + macro(u,v)));
      return [0.5 + nx, 0.5 + ny, 1];
    };
  }
  if (kind === 'ground') {
    const tuft = field(82, 89, rand);
    return (u, v) => {
      const soil = macro(u,v), mid = fine(u,v);
      const value = 0.73 + 0.30 * soil + 0.22 * mid + 0.16 * tuft(u,v) + 0.21 * (rand() - 0.5);
      // Warm, dry patches interrupt the green without hard-edged splats.
      const dry = Math.max(0, soil + 0.32 * mid);
      return [value + dry * 0.38, value - dry * 0.30, value - dry * 0.19];
    };
  }
  if (kind === 'concrete') {
    return (u, v) => {
      const joint = Math.min(u, 1-u, v, 1-v) < 0.009 ? 0.13 : 0;
      const value = 0.80 + 0.095 * macro(u,v) + 0.12 * fine(u,v) + 0.14 * (rand()-0.5) - joint;
      return [value, value, value];
    };
  }
  const lane = kind === 'asphalt';
  return (u, v) => {
    // One repeat across each surveyed lane. Slightly uneven, paired tyre paths
    // are anchored to the lane through bends, junctions and tile cuts.
    const drift = 0.017 * macro(u,v);
    const path = (Math.abs(u - 0.5 + drift) - 0.233) / 0.067;
    const polished = lane ? Math.exp(-path * path) : 0;
    const fleck = rand();
    const value = 0.745 + 0.11 * macro(u,v) + 0.12 * fine(u,v) +
      (fleck - 0.5) * 0.36 + (fleck > 0.975 ? 0.12 : 0) - polished * 0.125;
    return [value + polished * 0.015, value, value + polished * 0.012];
  };
}

function generate(kind: Detail) {
  const width = kind === 'ground' ? 256 : 128;
  const height = kind === 'asphalt' ? 256 : width;
  const data = new Uint8ClampedArray(width * height * 4);
  const pixel = sampler(kind);
  for (let j = 0, k = 0; j < height; ++j)
    for (let i = 0; i < width; ++i) {
      const [r, g, b] = pixel((i + 0.5) / width, (j + 0.5) / height);
      data[k++] = r * 255;
      data[k++] = g * 255;
      data[k++] = b * 255;
      data[k++] = 255;
    }
  const map = new T.DataTexture(new Uint8Array(data.buffer), width, height);
  map.name = 'Cuttack_' + kind;
  map.wrapS = map.wrapT = T.RepeatWrapping;
  if (kind === 'asphalt') map.repeat.set(1, 1 / 6.25);
  map.generateMipmaps = true;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.anisotropy = 2;
  map.needsUpdate = true;
  owned.add(map);
  return map;
}

// One allocation per map across the active streaming window. Disposing either
// map slot on a tile must not invalidate a texture in use by another tile.
function detail(kind: Detail, material: T.Material) {
  let entry = shared.get(kind);
  if (!entry) {
    entry = { texture: generate(kind), references: 0 };
    shared.set(kind, entry);
  }
  entry.references++;
  function release() {
    material.removeEventListener('dispose', release);
    if (entry && --entry.references === 0) {
      shared.delete(kind);
      entry.texture.dispose();
    }
  }
  material.addEventListener('dispose', release);
  return entry.texture;
}

// Integral repeats in a 500 m cell keep both LODs in phase. These coordinates
// stay in mesh space when the camera rebases, including negative tile indices.
function planar(geometry: T.BufferGeometry, period: number, relief = false) {
  const p = geometry.getAttribute('position');
  if (!p) return;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; ++i) {
    // Project concrete slightly obliquely so a vertical kerb or parapet
    // shows aggregate across its height without a second texture fetch.
    const y = relief ? p.getY(i) : 0;
    uv[i*2] = (p.getX(i) + 0.52 * y) / period;
    uv[i*2 + 1] = (p.getZ(i) + 0.86 * y) / period;
  }
  geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
}

const vegetationColors: Record<string, number> = {
  wood: 0x617442, forest: 0x526837, scrub: 0x939654, orchard: 0x8fa356,
  park: 0x79974e, garden: 0x69934d, grass: 0x92a357, meadow: 0xa0a95e, pitch: 0x699a52,
  grassland: 0xa7ad61, stadium: 0x628e48, recreation_ground: 0x9b9c65,
};

// A far tile has a single position buffer shared by all five facade styles.
// Project it once, keeping indexed geometry and a single GPU UV buffer.
const wallUVs = new WeakMap<T.BufferAttribute | T.InterleavedBufferAttribute, T.BufferAttribute>();
const wallSeeds = new WeakMap<T.BufferAttribute | T.InterleavedBufferAttribute, T.BufferAttribute>();

/** One byte per corner. An outline clipped into several tiles must retain
 * the same paint, window layout and lighting across the entire outline.
 * LOD1 shares positions across facade batches, so share their seeds too. */
export function styleFacades(mesh: T.Mesh): boolean {
  const geometry = mesh.geometry, p = geometry.getAttribute('position');
  if (!p || !(mesh.userData.buildingSpanData || mesh.userData.buildingRanges)) return false;
  let seeds = wallSeeds.get(p);
  if (!seeds) {
    seeds = new T.BufferAttribute(new Uint8Array(p.count), 1);
    wallSeeds.set(p, seeds);
  }
  const index = geometry.index?.array;
  for (const { id, start, end } of facadeRanges(mesh.userData, (index?.length ?? p.count) / 3)) {
    let h = typeof id === 'number' ? id : 0;
    if (typeof id === 'string') {
      for (let i = 0; i < id.length; i++) h = Math.imul(h, 31) + id.charCodeAt(i);
    }
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    const seed = ((h ^ (h >>> 16)) & 255) || 1;
    for (let i = start; i < end; i++) {
      const vertex = index ? index[i] : i;
      // LOD1 welds coincident corners, including a few adjoining properties.
      // Keep the shared owner intact and split only a conflicting batch.
      if (index && seeds.array[vertex] && seeds.array[vertex] !== seed) {
        mesh.geometry = geometry.toNonIndexed();
        return styleFacades(mesh);
      }
      seeds.array[vertex] = seed;
    }
  }
  geometry.setAttribute('ilFacadeSeed', seeds);
  return true;
}

function distantWindows(geometry: T.BufferGeometry) {
  const p = geometry.getAttribute('position');
  if (!p) return;
  let attribute = wallUVs.get(p);
  if (!attribute) {
    const uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) {
      uv[2*i] = (p.getX(i)*37 + p.getZ(i)*29)/500;
      uv[2*i+1] = -p.getY(i)/12.6;
    }
    attribute = new T.BufferAttribute(uv, 2);
    wallUVs.set(p, attribute);
  }
  geometry.setAttribute('uv', attribute);
}

function decorateHD(mesh: T.Mesh, material: T.MeshStandardMaterial, far: boolean) {
  const name = mesh.name, geometry = mesh.geometry;
  const set = (kind: Parameters<typeof hdSurface>[1], tint?: number) => {
    if (tint !== undefined) material.color.setHex(tint);
    hdSurface(material,kind,far);
  };
  if (/^Facade_/.test(name)) {
    if (!geometry.getAttribute('uv')) distantWindows(geometry);
    // The GLB's tiny embedded fallback is replaced before upload. Near and
    // distant walls use the same full four-bay atlas and illumination mask.
    const style = Number(name.slice('Facade_'.length));
    if (style===2) material.color.setHex(0xfff9f4);
    hdSurface(material,style===2 ? 'brick' : style===1 || style===3 ? 'balcony' : 'plaster',far,true,styleFacades(mesh));
  } else if (/^Track_Surface_(Road|Pitlane)(_|$)|^City_Roads$/.test(name)) {
    const lanes = /^Track_Surface_Road_\d{2,3}$/.test(name) && geometry.getAttribute('uv');
    // The compiler groups like surfaces using road_graph.SURFACES and
    // round(grip * 100). Keep tyre paths off slab and block paving.
    if (/^Track_Surface_Road_(96|93)$/.test(name)) {
      planar(geometry, 5);
      set('concrete', 0xd8dada);
    } else if (/^Track_Surface_Road_(87|85|83|81)$/.test(name)) {
      planar(geometry, .5);
      set('concrete', name.endsWith('_85') ? 0xe29877 : 0xc2b4a6);
    } else if (!lanes) {
      planar(geometry,5);
      // A fallback circuit without lane coordinates uses plain aggregate.
      set('gravel',0x8996a8);
    } else set('asphalt',0xffffff);
  } else if (/^(Terrain|City_Ground|Verge|Park|Green_\w+|Track_Surface_Grass(_\d+)?)$/.test(name)) {
    planar(geometry,12.5);
    const cover = name.replace(/^Green_/, '').toLowerCase();
    const tint = new T.Color(vegetationColors[cover] ?? 0x939453);
    material.color.setRGB(tint.r/.22, tint.g/.29, tint.b/.061);
    set('grass');
  } else if (name === 'Water') {
    planar(geometry,12.5);
    set('water',0x275760);
  } else if (/^Land_(sand|beach|wetland)$/.test(name)) {
    planar(geometry,10);
    set('sand',name==='Land_wetland' ? 0x939d72 : 0xffffff);
  } else if (/^Land_/.test(name)) {
    planar(geometry,10);
    set('concrete', name==='Land_residential' ? 0xf3debf : name==='Land_industrial' ? 0xbbb9be : 0xd7cebf);
  } else if (/^Track_Surface_Gravel_(67|65|57|55)$/.test(name)) {
    planar(geometry, 5);
    set('sand', name.endsWith('_57') ? 0xffffff : name.endsWith('_55') ? 0x866f56 : 0xbc947a);
  } else if (/^Track_Surface_Gravel|^Road(shoulder|bed|_Shoulder)|^Embankment_Riprap/.test(name)) {
    planar(geometry,5,true);
    set('gravel',0xe4d7c7);
  } else if (name === 'Building_Shutter_Glass' || name === 'Building_Balcony_Rail' ||
             name.startsWith('Building_Awning_') || name === 'Building_Tank') {
    // Preserve the authored gloss of glazing, steel and canvas.
    return false;
  } else if (name === 'Building_Shutter') {
    set('shutter');
  } else if (/^Landmark_/.test(name) && material.userData.nightEmissive) {
    // Floodlight lenses are luminaires, not concrete panels.
    return false;
  } else if (/^(Track_Surface_Kerb|Sidewalk|Kerb_Face|Embankment|Bridge_|Roof_|Building_|Landmark_|Prop_MappedBarrier)/.test(name)) {
    planar(geometry,2.5,true);
    material.color.multiplyScalar(1.57);
    set('concrete');
  } else if (/^(Lane_Dashes|Edge_Stripe|Centre_Line|Zebra_Crossing)/.test(name)) {
    planar(geometry,5);
    material.color.multiplyScalar(1.52);
    set('concrete');
  } else return false;
  return true;
}

export function detailSurface(mesh: T.Mesh, material: T.Material, far = false) {
  if (!(material instanceof T.MeshStandardMaterial) || mesh.userData.collider || decorated.has(material) ||
      (material.map && !mesh.name.startsWith('Facade_'))) return;
  if (webSurfacesAvailable() && decorateHD(mesh,material,far)) {
    decorated.add(material);
    return;
  }
  // Non-browser workers and hosts without ImageBitmap keep lightweight
  // procedural maps and the embedded fallback windows.
  const name = mesh.name, geometry = mesh.geometry;
  if (/^Track_Surface_(Road|Pitlane)(_|$)|^City_Roads$/.test(name)) {
    const lanes = /^Track_Surface_Road_\d{2,3}$/.test(name) && !!geometry.getAttribute('uv');
    if (!lanes) planar(geometry, 5);
    material.color.setRGB(0.115, 0.126, 0.14);
    material.map = material.roughnessMap = detail(lanes ? 'asphalt' : 'aggregate', material);
    material.roughness = 0.99;
  } else if (/^(Terrain|City_Ground|Verge|Park|Green_\w+|Track_Surface_Grass(_\d+)?)$/.test(name)) {
    planar(geometry, 50);
    material.color.set(vegetationColors[name.replace(/^Green_/, '').toLowerCase()] ?? 0x9da563);
    material.map = detail('ground', material);
    material.roughness = 0.98;
  } else if (name === 'Water') {
    planar(geometry, 12.5);
    material.color.set(0x285c65);
    material.roughness = 0.255;
    material.metalness = 0;
    material.normalMap = detail('ripples', material);
    material.normalScale.setScalar(0.63);
  } else if (/^(Track_Surface_Kerb|Sidewalk|Kerb_Face|Embankment(_Crown|_Riprap)?|Bridge_Parapet|Roof_Slab|Building_(Plinth|Cornice))$/.test(name)) {
    planar(geometry, 2.5, true);
    material.map = detail('concrete', material);
    material.roughness = 0.86;
  } else if (/^Track_Surface_Gravel/.test(name)) {
    planar(geometry, 5);
    material.map = detail('aggregate', material);
  } else return;
  decorated.add(material);
  material.needsUpdate = true;
}
