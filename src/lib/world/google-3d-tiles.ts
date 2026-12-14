// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Mesh, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { CUTTACK_ORIGIN as ANCHOR } from './geo-projection';

export interface BackdropOptions {
  enabled: boolean;
  synthetic: boolean;
  scene: Scene;
  camera: PerspectiveCamera;
  renderer: WebGLRenderer;
  /** A dedicated, unobscured HUD element. Keep other data credits separate. */
  attribution: HTMLElement;
}

export interface GoogleBackdrop {
  update(origin: { x: number; y: number; z: number }): void;
  dispose(): void;
}

// A separate selection frustum keeps nearby terrain from requesting fine
// detail. A matching material clip rejects portions of tiles spanning the cut.
const START_M = 750;

function attributionPanel(parent: HTMLElement) {
  const panel = document.createElement('div');
  panel.style.cssText =
    'padding:5px 9px;color:#fff;background:#101215eb;font:12px/1.45 Arial,sans-serif;white-space:normal;letter-spacing:normal;text-transform:none;pointer-events:auto';
  const label = document.createElement('span');
  label.textContent = 'Skyline by Google Maps';
  label.translate = false;
  const providers = document.createElement('span');
  panel.append(label, providers);
  for (const [text, url] of [
    ['Terms', 'https://maps.google.com/help/terms_maps/'],
    ['Privacy', 'https://policies.google.com/privacy'],
  ]) {
    const a = document.createElement('a');
    a.href = url;
    a.textContent = text;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.cssText = 'margin-left:8px;color:inherit;text-decoration:underline';
    panel.append(a);
  }
  parent.append(panel);
  return { panel, providers };
}

/** Browser-only visual overlay. No dependency or tile is loaded without opt-in.
 * No tile content is passed to colliders, route selection, exporters or storage. */
export async function createGoogleBackdrop(options: BackdropOptions): Promise<GoogleBackdrop | null> {
  const { enabled, synthetic, scene, camera, renderer, attribution } = options;
  if (
    !enabled ||
    synthetic ||
    typeof window === 'undefined' ||
    navigator.onLine === false ||
    !attribution ||
    camera.far <= START_M
  )
    return null;
  const apiToken = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim();
  if (!apiToken) return null;
  // Leave the conditional directly around the imports. Both Next and esbuild
  // remove this optional renderer from keyless builds before module resolution.
  const libraries = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
    ? Promise.all([
        import('three'),
        import('3d-tiles-renderer/three'),
        import('3d-tiles-renderer/core'),
        import('3d-tiles-renderer/three/plugins'),
        import('three/addons/loaders/DRACOLoader.js'),
      ])
    : null;
  if (!libraries) return null;

  const [
    { Matrix4, Plane, Vector3, PerspectiveCamera },
    { TilesRenderer },
    { LRUCache },
    { GLTFExtensionsPlugin, GoogleCloudAuthPlugin },
    { DRACOLoader },
  ] = await libraries;
  const tiles = new TilesRenderer();
  tiles.fetchOptions = { cache: 'no-store', credentials: 'omit' };
  tiles.loadSiblings = false;
  // Session-only renderer working set, isolated from the global renderer cache.
  tiles.lruCache = new LRUCache();
  tiles.lruCache.minBytesSize = 24 * 1024 * 1024;
  tiles.lruCache.maxBytesSize = 64 * 1024 * 1024;
  const draco = new DRACOLoader()
    .setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/')
    .setWorkerLimit(2);
  tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken, autoRefreshToken: true }));
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco, autoDispose: false }));

  // Invert ENU -> ECEF, then rotate ENU (east,north,up) to (east,up,-north).
  const transform = tiles.ellipsoid
    .getEastNorthUpFrame((ANCHOR.lat * Math.PI) / 180, (ANCHOR.lon * Math.PI) / 180, ANCHOR.alt, new Matrix4())
    .invert()
    .premultiply(new Matrix4().makeRotationX(-Math.PI / 2));
  tiles.group.matrixAutoUpdate = false;
  const skyline = new PerspectiveCamera();
  const clip = new Plane();
  const direction = new Vector3();
  const point = new Vector3();
  const { panel, providers } = attributionPanel(attribution);
  const previousClipping = renderer.localClippingEnabled;
  renderer.localClippingEnabled = true;
  tiles.setCamera(skyline);
  tiles.addEventListener('load-model', ({ scene: model }) => {
    model.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) material.clippingPlanes = [clip];
    });
  });
  scene.add(tiles.group);
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    tiles.group.removeFromParent();
    renderer.localClippingEnabled = previousClipping;
    panel.remove();
    tiles.dispose();
    draco.dispose();
  }
  tiles.addEventListener('load-error', ({ tile }) => {
    // Never print the request URL or session token. A failed root is optional.
    if (!tile) dispose();
  });
  return {
    dispose,
    update(origin) {
      if (disposed) return;
      if (navigator.onLine === false) return dispose();
      camera.updateWorldMatrix(true, false);
      camera.matrixWorld.decompose(skyline.position, skyline.quaternion, skyline.scale);
      skyline.fov = camera.fov;
      skyline.aspect = camera.aspect;
      skyline.zoom = camera.zoom;
      skyline.near = START_M;
      skyline.far = camera.far;
      skyline.updateProjectionMatrix();
      skyline.updateMatrixWorld();
      skyline.getWorldDirection(direction);
      point.copy(skyline.position).addScaledVector(direction, START_M);
      clip.setFromNormalAndCoplanarPoint(direction, point);
      tiles.group.matrix.makeTranslation(-origin.x, -origin.y, -origin.z).multiply(transform);
      tiles.group.updateMatrixWorld(true);
      tiles.setResolutionFromRenderer(skyline, renderer);
      tiles.update();
      const credit = tiles
        .getAttributions()
        .filter((item) => item.type === 'string' && item.value)
        .map((item) => item.value)
        .join(' · ');
      const text = credit ? ' · ' + credit : '';
      if (providers.textContent !== text) providers.textContent = text;
    },
  };
}
