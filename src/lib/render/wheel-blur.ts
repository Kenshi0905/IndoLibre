import * as THREE from "three";

/*
 * Wheels at speed. A wheel turns about 200° per frame at 250 km/h, so its spokes strobe: they stand still, crawl or
 * turn backwards. Two things stop it (driven from corner-rig.ts `updateCorners`):
 *  - the spin drawn each frame is capped (SPIN_CAP_RAD, under half the spacing of a seven-spoke wheel), so spokes
 *    never jump far enough to read as turning backwards;
 *  - above about 30 km/h the solid rim gives way to a blurred one: the car's own blurred rim where its model has one
 *    (`WHEEL_xx_RIMBLUR`, ported from the mod's RIM_BLUR meshes, which the mod shows above 30 km/h), else a disc of the
 *    rim's mean colour over the rim's face, the spokes' radial-blurred average.
 * The player's car (and any car with its own materials) crossfades: the blurred rim fades in from BLUR_ON_MS to
 * BLUR_FULL_MS, and the solid rim goes once it is half in. The AI field's cars share their materials (one instanced
 * draw for all of them), so they switch at the middle of that range, with a little hysteresis.
 * Brake discs, callipers and hubs stay as they are. `?wheelblur=off` leaves wheels as they were (no cap, no blur).
 */

/** Rim speed (m/s at the tyre's radius) where the blurred rim starts to show, and where it is fully in */
export const BLUR_ON_MS = 6.5;
export const BLUR_FULL_MS = 10.5;
/** The most a wheel's drawn spin moves in one frame (rad) */
export const SPIN_CAP_RAD = 0.4;
/** What stays when the rim blurs (discs, callipers, hubs but not hubcaps, nuts) */
const KEEP_RE = /disc|disk|brake|rotor|calip|(^|[^a-z])hub(?!cap)|nut|bolt|valve|upright|susp/i;
/** The fallback disc's opacity, at full blur */
const DISC_OPACITY = 0.82;

export function wheelBlurRequested(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("wheelblur") !== "off";
}

export interface WheelBlur {
  /** The rim parts that go at speed (a group made for them in the spin group) */
  solid: THREE.Object3D;
  /** The blurred rim: the model's own, or the fallback disc */
  blurred: THREE.Object3D;
  /** Materials whose opacity follows the blur (the car's own copies), with their own opacity; empty: switched whole */
  fade: { material: THREE.Material; opacity: number }[];
  /** The blurred rim's opaque layers (its base and lip, under the blended spokes): switched with the solid rim */
  switched: THREE.Object3D[];
  /** The solid rim goes at speed (under the model's own blurred rim); under the fallback disc it stays, faint */
  hideSolid: boolean;
  /** Shown now (the switched kind's state, for its hysteresis) */
  on: boolean;
}

const names = (o: THREE.Object3D) => {
  const m = (o as THREE.Mesh).material;
  return [o.name, ...(Array.isArray(m) ? m : m ? [m] : []).map((x) => x.name ?? "")].join(" ");
};

/** The fallback discs' geometry, one per size (to the millimetre) and side: the AI field's pool instances them */
const discGeometries = new Map<string, THREE.BufferGeometry>();

function discGeometry(radiusM: number, isLeft: boolean): THREE.BufferGeometry {
  const key = `${Math.round(radiusM * 1000)}:${isLeft ? "L" : "R"}`;
  let g = discGeometries.get(key);
  if (!g) {
    g = new THREE.CircleGeometry(Math.round(radiusM * 1000) / 1000, 32).rotateY(isLeft ? Math.PI / 2 : -Math.PI / 2);
    discGeometries.set(key, g);
  }
  return g;
}

/** Shared fallback disc materials for cars that share their materials, by colour */
const sharedDiscs = new Map<number, THREE.MeshStandardMaterial>();

function discMaterial(colour: THREE.Color, own: boolean): THREE.MeshStandardMaterial {
  const key = colour.getHex();
  const cached = own ? null : sharedDiscs.get(key);
  if (cached) return cached;
  const m = new THREE.MeshStandardMaterial({
    color: colour,
    metalness: 0.55,
    roughness: 0.45,
    transparent: true,
    opacity: own ? 0 : DISC_OPACITY,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  m.name = "lc-wheel-blur-disc";
  if (!own) sharedDiscs.set(key, m);
  return m;
}

/**
 * Sets up a corner's blur: the solid rim's parts are gathered into a group of their own inside `spin`, and the blurred
 * rim is the model's `<wheelName>_RIMBLUR` or a disc made over the rim's outer face. `ownMaterials`: the car's
 * materials are its own (not shared with the AI field's pool), so the blur can fade. Null: nothing to blur.
 */
export function attachWheelBlur(
  spin: THREE.Object3D,
  wheelName: string,
  opts: { isLeft: boolean; tyreRadiusM: number; ownMaterials: boolean }
): WheelBlur | null {
  const blurNode = spin.getObjectByName(`${wheelName}_RIMBLUR`) ?? null;
  // The model's blurred rim never draws at rest, nor at all with the blur off
  if (blurNode) blurNode.visible = false;
  if (!wheelBlurRequested()) return null;
  spin.updateWorldMatrix(true, true);
  // The rim materials the model's blurred rim stands in for (the port's `hides`: the parts under the mod's RIM_xx);
  // without the list, every rim part but the discs, callipers and hubs
  const hides = blurNode?.userData?.hides as string[] | undefined;
  const hidden = Array.isArray(hides) && hides.length > 0 ? new Set(hides) : null;
  const solidMeshes: THREE.Mesh[] = [];
  spin.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.name.endsWith("_TYRE")) return;
    for (let p: THREE.Object3D | null = o; p && p !== spin; p = p.parent) if (p === blurNode) return;
    if (hidden) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (!mats.every((m) => hidden.has(m.name))) return;
    } else if (KEEP_RE.test(names(o))) return;
    solidMeshes.push(mesh);
  });
  if (solidMeshes.length === 0) return null;
  const solid = new THREE.Group();
  solid.name = `${wheelName}_SOLID`;
  spin.add(solid);
  solid.updateWorldMatrix(true, false);
  for (const m of solidMeshes) solid.attach(m);

  const fade: WheelBlur["fade"] = [];
  const switched: THREE.Object3D[] = [];
  let blurred: THREE.Object3D;
  if (blurNode) {
    blurred = blurNode;
    blurNode.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      // An opaque layer is switched; a blended one fades on a car with its own materials
      if (!mats.some((m) => m.transparent)) {
        switched.push(mesh);
        return;
      }
      if (!opts.ownMaterials) return;
      const own = mats.map((m) => {
        const c = m.clone();
        fade.push({ material: c, opacity: m.opacity });
        return c;
      });
      mesh.material = Array.isArray(mesh.material) ? own : own[0];
    });
  } else {
    // The rim's extent in the spin group's frame: its radius (under the tyre's bead) and its outer face
    const toSpin = new THREE.Matrix4().copy(spin.matrixWorld).invert();
    const v = new THREE.Vector3();
    const m4 = new THREE.Matrix4();
    let r = 0;
    let face = opts.isLeft ? -Infinity : Infinity;
    const colour = new THREE.Color(0, 0, 0);
    let weight = 0;
    for (const mesh of solidMeshes) {
      const p = mesh.geometry.getAttribute("position");
      if (!p) continue;
      m4.multiplyMatrices(toSpin, mesh.matrixWorld);
      const step = Math.max(1, Math.floor(p.count / 2000));
      for (let i = 0; i < p.count; i += step) {
        v.fromBufferAttribute(p, i).applyMatrix4(m4);
        r = Math.max(r, Math.hypot(v.y, v.z));
        face = opts.isLeft ? Math.max(face, v.x) : Math.min(face, v.x);
      }
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const std = mat as THREE.MeshStandardMaterial;
        if (!std.color) continue;
        // A textured rim's colour is mostly its map's: taken as a mid-dark metal
        colour.add(std.map ? new THREE.Color(0.18, 0.18, 0.19) : std.color);
        weight++;
      }
    }
    if (!(r > 0.05) || !Number.isFinite(face)) {
      solid.parent?.remove(solid);
      for (const m of solidMeshes) spin.attach(m);
      return null;
    }
    r = Math.min(r, 0.85 * opts.tyreRadiusM);
    if (weight > 0) colour.multiplyScalar(1 / weight);
    const geometry = discGeometry(r * 0.97, opts.isLeft);
    const material = discMaterial(colour, opts.ownMaterials);
    const disc = new THREE.Mesh(geometry, material);
    disc.name = `${wheelName}_BLURDISC`;
    disc.position.x = face + (opts.isLeft ? 0.002 : -0.002);
    disc.renderOrder = 2;
    spin.add(disc);
    blurred = disc;
    if (opts.ownMaterials) fade.push({ material, opacity: DISC_OPACITY });
  }
  blurred.visible = false;
  return { solid, blurred, fade, switched, hideSolid: blurNode !== null, on: false };
}

/** Releases what the blur made for this car alone (its own materials; the shared discs and their geometry stay) */
export function disposeWheelBlur(blur: WheelBlur): void {
  for (const f of blur.fade) f.material.dispose();
}

/** Shows the blur at `amount` (0 still .. 1 at speed) */
export function updateWheelBlur(blur: WheelBlur, amount: number): void {
  if (blur.fade.length > 0) {
    const half = amount >= 0.5;
    blur.blurred.visible = amount > 0.01;
    blur.solid.visible = !blur.hideSolid || !half;
    for (const s of blur.switched) s.visible = half;
    for (const f of blur.fade) f.material.opacity = f.opacity * amount;
    return;
  }
  const on = blur.on ? amount > 0.4 : amount > 0.6;
  if (on === blur.on) return;
  blur.on = on;
  blur.blurred.visible = on;
  blur.solid.visible = !blur.hideSolid || !on;
}
