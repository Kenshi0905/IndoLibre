import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { moveToDriverHeadLayer } from "./layers";
import { SATIN_PAINT } from "./paint-finish";
import { registerFinishLobe } from "./car-surface";

/**
 * The driver's helmet for a car body without a driver of its own (the 2026 Prototype's): an aero shell in the livery's
 * primary colour, a secondary band and chin, an accent stripe over the crown, a mirrored visor and the HANS collar.
 * Plain geometry with no lettering. Centred on its origin: +X left, +Y up, +Z forward.
 *
 * One mesh and one draw: the five parts are merged into one geometry shared by every helmet, each part's UVs on one
 * texel of a 5 x 1 strip. A helmet's colours are its own strip (`map`); the finishes are strips every helmet shares
 * (R clearcoat, G roughness, B metalness, and the clearcoat's roughness), so the satin paint, the mirrored visor and
 * the matte collar each keep their own.
 *
 * It sits on the driver-head layer, so the cockpit view leaves it out while it still shadows the cockpit.
 */
export interface DriverHelmet {
  group: THREE.Group;
  setColours: (primary: string, secondary: string, accent: string) => void;
  dispose: () => void;
}

/** Shell radii (m): a little narrower than long, like a race helmet */
const R = 0.134;
const SCALE = new THREE.Vector3(0.95, 1.0, 1.1);

/** The strip's texels, one per part */
const PRIMARY = 0;
const ACCENT = 1;
const SECONDARY = 2;
const VISOR = 3;
const COLLAR = 4;
const PARTS = 5;

const VISOR_COLOUR = 0x101418;
const COLLAR_COLOUR = 0x141414;

/** Each part's finish: clearcoat, roughness, metalness, clearcoat roughness */
const FINISH: readonly (readonly [number, number, number, number])[] = [
  [SATIN_PAINT.clearcoat, SATIN_PAINT.roughness, SATIN_PAINT.metalness, SATIN_PAINT.clearcoatRoughness],
  [SATIN_PAINT.clearcoat, SATIN_PAINT.roughness, SATIN_PAINT.metalness, SATIN_PAINT.clearcoatRoughness],
  [SATIN_PAINT.clearcoat, SATIN_PAINT.roughness, SATIN_PAINT.metalness, SATIN_PAINT.clearcoatRoughness],
  [1, 0.06, 0.9, 0],
  [0, 0.8, 0, 0],
];

function strip(data: Uint8Array, colorSpace: THREE.ColorSpace): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, PARTS, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = colorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

let shared: {
  geometry: THREE.BufferGeometry;
  finish: THREE.DataTexture;
  coatRoughness: THREE.DataTexture;
  /** R: the visor's thin-film iridescence, nothing elsewhere */
  iridescence: THREE.DataTexture;
} | null = null;

/** The visor's coating: a thin film over the mirror that turns its reflection blue-violet to gold with the angle */
const VISOR_FILM_IOR = 1.8;
const VISOR_FILM_NM = { min: 100, max: 420 };

function sharedParts(): NonNullable<typeof shared> {
  if (shared) return shared;
  const part = (geo: THREE.BufferGeometry, texel: number, matrix: THREE.Matrix4): THREE.BufferGeometry => {
    geo.applyMatrix4(matrix);
    const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
    const u = (texel + 0.5) / PARTS;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u, 0.5);
    return geo;
  };
  const scaled = new THREE.Matrix4().makeScale(SCALE.x, SCALE.y, SCALE.z);
  const collar = new THREE.Object3D();
  collar.rotation.set(Math.PI / 2, 0, Math.PI * 0.8);
  collar.position.set(0, -0.125, -0.02);
  collar.updateMatrix();
  const parts = [
    // Shell, open at the neck
    part(new THREE.SphereGeometry(R, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.78), PRIMARY, scaled),
    // Accent stripe front to back over the crown
    part(new THREE.SphereGeometry(R * 1.004, 8, 24, Math.PI * 0.5 - 0.09, 0.18, 0, Math.PI * 0.62), ACCENT, scaled),
    // Band around the lower shell and the chin bar
    part(new THREE.SphereGeometry(R * 1.003, 32, 6, 0, Math.PI * 2, Math.PI * 0.6, Math.PI * 0.16), SECONDARY, scaled),
    // Visor: a window on +Z (phi = pi / 2 faces +Z in three's sphere)
    part(new THREE.SphereGeometry(R * 1.008, 24, 10, Math.PI * 0.18, Math.PI * 0.64, Math.PI * 0.36, Math.PI * 0.19), VISOR, scaled),
    // HANS collar on the shoulders
    part(new THREE.TorusGeometry(0.105, 0.03, 10, 28, Math.PI * 1.4), COLLAR, collar.matrix),
  ];
  const geometry = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  if (!geometry) throw new Error("driver-helmet: failed to merge the helmet's parts");
  geometry.computeBoundingSphere();
  const finish = new Uint8Array(PARTS * 4);
  const coat = new Uint8Array(PARTS * 4);
  FINISH.forEach(([clearcoat, roughness, metalness, coatRoughness], i) => {
    finish.set([Math.round(clearcoat * 255), Math.round(roughness * 255), Math.round(metalness * 255), 255], i * 4);
    coat.set([0, Math.round(coatRoughness * 255), 0, 255], i * 4);
  });
  const film = new Uint8Array(PARTS * 4);
  film.set([255, 255, 255, 255], VISOR * 4);
  shared = {
    geometry,
    finish: strip(finish, THREE.NoColorSpace),
    coatRoughness: strip(coat, THREE.NoColorSpace),
    iridescence: strip(film, THREE.NoColorSpace),
  };
  return shared;
}

const _colour = new THREE.Color();

export function createDriverHelmet(): DriverHelmet {
  const parts = sharedParts();
  const group = new THREE.Group();
  group.name = "DRIVER_HELMET";

  // The colours as sRGB bytes, the strip decoded to linear by the GPU as a material's colour would be
  const colours = new Uint8Array(PARTS * 4).fill(255);
  const setTexel = (texel: number, colour: THREE.ColorRepresentation) => {
    _colour.set(colour).getRGB(_colour, THREE.SRGBColorSpace);
    colours[texel * 4] = Math.round(_colour.r * 255);
    colours[texel * 4 + 1] = Math.round(_colour.g * 255);
    colours[texel * 4 + 2] = Math.round(_colour.b * 255);
  };
  setTexel(PRIMARY, 0x00a1de);
  setTexel(SECONDARY, 0x0f172a);
  setTexel(ACCENT, 0xfad201);
  setTexel(VISOR, VISOR_COLOUR);
  setTexel(COLLAR, COLLAR_COLOUR);
  const map = strip(colours, THREE.SRGBColorSpace);

  // The strips scale these: each part's finish is its texel's
  const material = new THREE.MeshPhysicalMaterial({
    map,
    roughness: 1,
    metalness: 1,
    roughnessMap: parts.finish,
    metalnessMap: parts.finish,
    clearcoat: 1,
    clearcoatMap: parts.finish,
    clearcoatRoughness: 1,
    clearcoatRoughnessMap: parts.coatRoughness,
    iridescenceMap: parts.iridescence,
    iridescenceIOR: VISOR_FILM_IOR,
    iridescenceThicknessMinimum: VISOR_FILM_NM.min,
    iridescenceThicknessMaximum: VISOR_FILM_NM.max,
  });
  // The visor's film (Medium and up)
  registerFinishLobe(material, (on) => {
    material.iridescence = on ? 1 : 0;
  });
  const mesh = new THREE.Mesh(parts.geometry, material);
  mesh.name = "DRIVER_HELMET_Shell";
  mesh.castShadow = true;
  group.add(mesh);

  moveToDriverHeadLayer(group);

  return {
    group,
    setColours: (p, s, a) => {
      setTexel(PRIMARY, p);
      setTexel(SECONDARY, s);
      setTexel(ACCENT, a);
      map.needsUpdate = true;
    },
    dispose: () => {
      // The geometry and the finish strips are shared by every helmet and stay
      map.dispose();
      material.dispose();
      group.removeFromParent();
    },
  };
}
