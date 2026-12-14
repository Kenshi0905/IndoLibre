import * as THREE from "three";
import type { BodyKind } from "@/lib/cars/body-kind";
import { carFxSlotsAt, type CarFxSlots } from "./car-fx-slots";
import { carShadowProxyGeometry, carShadowProxyMaterial } from "./car-shadow-proxy";
import { CONTACT_SHADOW_RENDER_ORDER, contactShadowMaterial } from "./contact-shadow";
import { getFlareTexture } from "./car-headlights";
import { DETAIL_LAYER, SHADOW_PROXY_LAYER } from "./layers";
import { pooledTyreShadowMaterial, TYRE_SHADOW_RENDER_ORDER } from "./tyre-contact-shadow";

/**
 * The AI field's per-car extras in shared draws: every opponent's sun-shadow silhouette (one InstancedMesh per body
 * kind), car-wide contact shadow (one InstancedMesh), tyre contact shadows (one batch of quads, each fading with its
 * own vertex alpha) and lamp flares (one InstancedMesh of camera-facing quads, each lamp's colour and opacity in its
 * instance colour), instead of a draw or four per car each. The rigs keep stand-ins (`car-fx-slots.ts`) placed, shown
 * and hidden by the same code as their own meshes were; `sync` reads them before each render, after the scene's world
 * matrices are updated and before anything is culled or drawn, so the pools never lag the cars.
 *
 * InstancedMesh rather than BatchedMesh: the same geometry for every instance, per-instance colour on WebGL and WebGPU
 * alike, and no splitting of the draw on WebGPU.
 */

const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _colour = new THREE.Color();
const _corner = new THREE.Vector3();

/** Each pool by its group (the session finds the visual-fx manager's under its group: poolsUnder) */
const pools = new WeakMap<THREE.Object3D, CarFxPool>();

/** The extras pools among `root`'s children (the visual-fx manager's group) */
export function carFxPoolsUnder(root: THREE.Object3D): CarFxPool[] {
  const out: CarFxPool[] = [];
  for (const child of root.children) {
    const pool = pools.get(child);
    if (pool) out.push(pool);
  }
  return out;
}

/** Whether `obj` is drawn: it and every parent up to the rig's root shown */
function shown(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    if (!o.visible) return false;
    if (o === root) return true;
  }
  return false;
}

/** An InstancedMesh refilled each sync, grown when the field outgrows it; its bounding sphere covers what it holds */
class InstancePool {
  mesh: THREE.InstancedMesh;
  private count = 0;
  private readonly min = new THREE.Vector3();
  private readonly max = new THREE.Vector3();
  private readonly geometryRadius: number;

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly geometry: THREE.BufferGeometry,
    private readonly material: THREE.Material,
    private readonly setup: (mesh: THREE.InstancedMesh) => void,
    private readonly coloured: boolean
  ) {
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    this.geometryRadius = geometry.boundingSphere!.radius + geometry.boundingSphere!.center.length();
    this.mesh = this.build(16);
  }

  private build(capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (this.coloured) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.count = 0;
    mesh.visible = false;
    mesh.boundingSphere = new THREE.Sphere();
    this.setup(mesh);
    this.parent.add(mesh);
    return mesh;
  }

  begin(): void {
    this.count = 0;
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
  }

  /** Adds an instance with this matrix (in the pool's frame) and, for a coloured pool, colour */
  push(matrix: THREE.Matrix4, colour?: THREE.Color): void {
    let mesh = this.mesh;
    if (this.count >= mesh.instanceMatrix.count) {
      // Twice the room, keeping what this sync has written so far
      const grown = this.build(mesh.instanceMatrix.count * 2);
      (grown.instanceMatrix.array as Float32Array).set(mesh.instanceMatrix.array as Float32Array);
      if (grown.instanceColor && mesh.instanceColor) {
        (grown.instanceColor.array as Float32Array).set(mesh.instanceColor.array as Float32Array);
      }
      mesh.removeFromParent();
      mesh.dispose();
      this.mesh = mesh = grown;
    }
    matrix.toArray(mesh.instanceMatrix.array, this.count * 16);
    if (colour && mesh.instanceColor) colour.toArray(mesh.instanceColor.array, this.count * 3);
    const e = matrix.elements;
    // The instance's reach: its translation and the geometry's radius at the matrix's largest scale
    const s = Math.sqrt(Math.max(e[0] * e[0] + e[1] * e[1] + e[2] * e[2], e[4] * e[4] + e[5] * e[5] + e[6] * e[6], e[8] * e[8] + e[9] * e[9] + e[10] * e[10]));
    const r = this.geometryRadius * s;
    this.min.min(_corner.set(e[12] - r, e[13] - r, e[14] - r));
    this.max.max(_corner.set(e[12] + r, e[13] + r, e[14] + r));
    this.count++;
  }

  end(): void {
    const mesh = this.mesh;
    mesh.count = this.count;
    mesh.visible = this.count > 0;
    if (!this.count) return;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, this.count * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, this.count * 3);
      mesh.instanceColor.needsUpdate = true;
    }
    const sphere = mesh.boundingSphere!;
    sphere.center.addVectors(this.min, this.max).multiplyScalar(0.5);
    sphere.radius = this.min.distanceTo(this.max) * 0.5;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
  }
}

/** Quads written on the CPU in the pool's frame, an RGBA colour per vertex; one draw for all of them */
class QuadBatch {
  readonly mesh: THREE.Mesh;
  private capacity = 0;
  private count = 0;
  private readonly min = new THREE.Vector3();
  private readonly max = new THREE.Vector3();

  constructor(parent: THREE.Object3D, material: THREE.Material) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = true;
    this.mesh.visible = false;
    this.grow(32);
    parent.add(this.mesh);
  }

  private grow(capacity: number): void {
    const old = this.mesh.geometry;
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(new Float32Array(capacity * 12), 3);
    const colour = new THREE.BufferAttribute(new Float32Array(capacity * 16), 4);
    position.setUsage(THREE.DynamicDrawUsage);
    colour.setUsage(THREE.DynamicDrawUsage);
    const oldPos = old.getAttribute("position") as THREE.BufferAttribute | undefined;
    const oldCol = old.getAttribute("color") as THREE.BufferAttribute | undefined;
    if (oldPos) (position.array as Float32Array).set(oldPos.array as Float32Array);
    if (oldCol) (colour.array as Float32Array).set(oldCol.array as Float32Array);
    // A 1 m quad's corners as PlaneGeometry(1, 1) has them: (-x +y), (+x +y), (-x -y), (+x -y)
    const uv = new Float32Array(capacity * 8);
    const index = new Uint32Array(capacity * 6);
    for (let q = 0; q < capacity; q++) {
      uv.set([0, 1, 1, 1, 0, 0, 1, 0], q * 8);
      const v = q * 4;
      index.set([v, v + 2, v + 1, v + 2, v + 3, v + 1], q * 6);
    }
    geometry.setAttribute("position", position);
    geometry.setAttribute("color", colour);
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.boundingSphere = new THREE.Sphere();
    geometry.setDrawRange(0, 0);
    this.mesh.geometry = geometry;
    old.dispose();
    this.capacity = capacity;
  }

  begin(): void {
    this.count = 0;
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
  }

  /** Adds the 1 m quad `matrix` places (in the pool's frame), with vertex alpha `alpha` and black colour */
  push(matrix: THREE.Matrix4, alpha: number): void {
    if (this.count >= this.capacity) this.grow(this.capacity * 2);
    const geometry = this.mesh.geometry;
    const pos = geometry.getAttribute("position").array as Float32Array;
    const col = geometry.getAttribute("color").array as Float32Array;
    const base = this.count * 4;
    for (let k = 0; k < 4; k++) {
      _corner.set(k % 2 === 0 ? -0.5 : 0.5, k < 2 ? 0.5 : -0.5, 0).applyMatrix4(matrix);
      _corner.toArray(pos, (base + k) * 3);
      this.min.min(_corner);
      this.max.max(_corner);
      col[(base + k) * 4] = 0;
      col[(base + k) * 4 + 1] = 0;
      col[(base + k) * 4 + 2] = 0;
      col[(base + k) * 4 + 3] = alpha;
    }
    this.count++;
  }

  end(): void {
    const geometry = this.mesh.geometry;
    this.mesh.visible = this.count > 0;
    geometry.setDrawRange(0, this.count * 6);
    if (!this.count) return;
    for (const [name, size] of [["position", 12], ["color", 16]] as const) {
      const attr = geometry.getAttribute(name) as THREE.BufferAttribute;
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, this.count * size);
      attr.needsUpdate = true;
    }
    const sphere = geometry.boundingSphere!;
    sphere.center.addVectors(this.min, this.max).multiplyScalar(0.5);
    sphere.radius = this.min.distanceTo(this.max) * 0.5;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

export class CarFxPool {
  readonly group = new THREE.Group();
  private readonly proxies = new Map<BodyKind, InstancePool>();
  private contact: InstancePool | null = null;
  private flares: InstancePool | null = null;
  private flareMaterial: THREE.MeshBasicMaterial | null = null;
  private tyres: QuadBatch | null = null;
  private readonly flareGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly contactGeometry = new THREE.PlaneGeometry(1, 1);

  /** The loading warm-up's parked rigs: every stand-in of theirs drawn, shown or not (warmUp) */
  private warmRoots: readonly THREE.Object3D[] | null = null;

  constructor() {
    this.group.name = "CarFxPool";
    pools.set(this.group, this);
  }

  /**
   * Until `endWarmUp`, every sync also draws each of `roots`' stand-ins, hidden or unlit ones included: the flares (lit
   * at the first dusk or brake), the shadows. The loading's compile then builds their pipelines and programs, not the
   * first frames that show them
   */
  warmUp(roots: readonly THREE.Object3D[]): void {
    this.warmRoots = roots.length ? roots : null;
  }

  endWarmUp(): void {
    this.warmRoots = null;
  }

  private proxyPool(kind: BodyKind): InstancePool {
    let pool = this.proxies.get(kind);
    if (!pool) {
      pool = new InstancePool(this.group, carShadowProxyGeometry(kind), carShadowProxyMaterial(), (mesh) => {
        mesh.name = `CarShadowProxyPool_${kind}`;
        mesh.layers.set(SHADOW_PROXY_LAYER);
        mesh.castShadow = true;
        mesh.receiveShadow = false;
      }, false);
      this.proxies.set(kind, pool);
    }
    return pool;
  }

  private contactPool(): InstancePool | null {
    if (this.contact) return this.contact;
    const material = contactShadowMaterial();
    if (!material) return null;
    this.contact = new InstancePool(this.group, this.contactGeometry, material, (mesh) => {
      mesh.name = "ContactShadowPool";
      mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
    }, false);
    return this.contact;
  }

  private flarePool(): InstancePool | null {
    if (this.flares) return this.flares;
    const map = getFlareTexture();
    if (!map) return null;
    // As the sprites' materials, their colour and opacity per instance: additive, so a colour scaled by the opacity
    // adds the same light as the colour drawn at that opacity
    this.flareMaterial = new THREE.MeshBasicMaterial({
      map,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.flares = new InstancePool(this.group, this.flareGeometry, this.flareMaterial, (mesh) => {
      mesh.name = "CarFlarePool";
      mesh.castShadow = false;
      mesh.receiveShadow = false;
    }, true);
    return this.flares;
  }

  private tyrePool(): QuadBatch | null {
    if (this.tyres) return this.tyres;
    const material = pooledTyreShadowMaterial();
    if (!material) return null;
    this.tyres = new QuadBatch(this.group, material);
    this.tyres.mesh.name = "TyreContactShadowPool";
    this.tyres.mesh.layers.set(DETAIL_LAYER);
    this.tyres.mesh.renderOrder = TYRE_SHADOW_RENDER_ORDER;
    return this.tyres;
  }

  /**
   * Refills the pools from the pooled rigs among `roots` (shown ones only), for a render with `camera`. Called before
   * every render of the scene: the flares face each camera (mirrors, the probe's faces, each screen) as sprites do.
   * The sun's shadow cameras are left out (they see the proxies' layer, and are orthographic): the view's render just
   * filled the pools, and on WebGPU the shadow maps render inside it, where a refill would turn the flares to the sun.
   */
  sync(camera: THREE.Camera, roots: readonly THREE.Object3D[]): void {
    if (camera.layers.isEnabled(SHADOW_PROXY_LAYER) || (camera as THREE.OrthographicCamera).isOrthographicCamera) return;
    this.group.updateWorldMatrix(true, false);
    _inv.copy(this.group.matrixWorld).invert();
    camera.getWorldQuaternion(_camQuat);

    for (const pool of this.proxies.values()) pool.begin();
    this.contact?.begin();
    this.flares?.begin();
    this.tyres?.begin();

    for (const root of roots) {
      if (!root.visible) continue;
      const slots = carFxSlotsAt(root);
      if (slots) this.add(root, slots);
    }
    if (this.warmRoots) for (const root of this.warmRoots) {
      const slots = carFxSlotsAt(root);
      if (slots) this.addAll(slots);
    }

    for (const pool of this.proxies.values()) pool.end();
    this.contact?.end();
    this.flares?.end();
    this.tyres?.end();
  }

  private add(root: THREE.Object3D, slots: CarFxSlots): void {
    const proxy = slots.proxy;
    if (proxy && shown(proxy, root)) {
      this.proxyPool(proxy.userData.proxyKind as BodyKind).push(_m.multiplyMatrices(_inv, proxy.matrixWorld));
    }
    const contact = slots.contact;
    if (contact && shown(contact, root)) this.contactPool()?.push(_m.multiplyMatrices(_inv, contact.matrixWorld));
    for (const tyre of slots.tyres) {
      const alpha = tyre.userData.opacity as number;
      if (alpha > 0 && shown(tyre, root)) this.tyrePool()?.push(_m.multiplyMatrices(_inv, tyre.matrixWorld), alpha);
    }
    const flares = slots.flares;
    if (flares) {
      this.addFlares(root, flares.front, flares.frontMat);
      this.addFlares(root, flares.rear, flares.rearMat);
    }
  }

  /** Every stand-in of a parked rig, shown or not, lit or not (the warm-up) */
  private addAll(slots: CarFxSlots): void {
    const proxy = slots.proxy;
    if (proxy) this.proxyPool(proxy.userData.proxyKind as BodyKind).push(_m.multiplyMatrices(_inv, proxy.matrixWorld));
    if (slots.contact) this.contactPool()?.push(_m.multiplyMatrices(_inv, slots.contact.matrixWorld));
    for (const tyre of slots.tyres) this.tyrePool()?.push(_m.multiplyMatrices(_inv, tyre.matrixWorld), 0.5);
    // A parked rig whose tyres' shadows are not placed yet: one quad at its contact shadow, for the batch's programs
    if (!slots.tyres.length && slots.contact) this.tyrePool()?.push(_m.multiplyMatrices(_inv, slots.contact.matrixWorld), 0.5);
    const flares = slots.flares;
    if (!flares) return;
    for (const f of [...flares.front, ...flares.rear]) {
      const pool = this.flarePool();
      if (!pool) return;
      pool.push(_m.multiplyMatrices(_inv, f.matrixWorld), _colour.setRGB(1, 1, 1));
    }
  }

  /**
   * A sprite faces the view plane, sized by its world scale: each flare's quad is turned to the camera's rotation at
   * the flare's world position, scaled as the sprite's matrix would scale it
   */
  private addFlares(root: THREE.Object3D, flares: readonly THREE.Object3D[], mat: { color: THREE.Color; opacity: number }): void {
    if (!(mat.opacity > 0)) return;
    for (const f of flares) {
      if (!shown(f, root)) continue;
      const pool = this.flarePool();
      if (!pool) return;
      const e = f.matrixWorld.elements;
      _pos.set(e[12], e[13], e[14]);
      _scale.set(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), 1);
      _m.compose(_pos, _camQuat, _scale).premultiply(_inv);
      pool.push(_m, _colour.copy(mat.color).multiplyScalar(mat.opacity));
    }
  }

  dispose(): void {
    for (const pool of this.proxies.values()) pool.dispose();
    this.proxies.clear();
    this.contact?.dispose();
    this.flares?.dispose();
    this.tyres?.dispose();
    this.flareMaterial?.dispose();
    this.flareGeometry.dispose();
    this.contactGeometry.dispose();
    this.contact = this.flares = null;
    this.tyres = null;
    this.group.removeFromParent();
  }
}
