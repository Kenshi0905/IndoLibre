import * as THREE from "three";
import { applyNodePatch } from "./node-patches";
import { patchShader } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/*
 * Wires and cables built as geometry (Norisring's crane cable, `stahlseil`): a tube a few centimetres across. Past the
 * distance where it is thinner than a pixel, rasterisation draws it on some pixels and not on others, so it breaks into
 * dashes that crawl as the camera moves. Humus's "phone-wire AA": the vertex shader keeps the tube at least about a
 * pixel wide (its vertices pushed out along their normals) and the fragment fades its alpha by how much it was widened,
 * so the wire covers what it really covers, as a thin, continuous, fainter line.
 *
 * A wire is a material named as one (WIRE_RE) on geometry whose triangles are thin and long; its radius is estimated
 * from the triangles' shortest edges (a tube's cross-section edges). It draws with the blended ones (writing depth).
 * `?wireaa=off` leaves them as they are.
 */

const WIRE_RE = /seil|cable|wire|cbl/i;
/** A wire's triangles: their median shortest edge under this (m), their median longest over this */
const THIN_M = 0.05;
const LONG_M = 0.5;
/** The tube's radius from its cross-section's edge (a hexagon's is its radius: kept a little under, never fatter) */
const RADIUS_PER_EDGE = 0.6;
/** The narrowest a wire is drawn (pixels across) */
const MIN_PX = 1.0;

export function wireAaRequested(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("wireaa") !== "off";
}

/** World size of one pixel at 1 m (2 tan(fov/2) / height): written before each wire draw for the view drawing it */
const pixelAngle = { value: 0.001 };
const _size = new THREE.Vector2();

/** Each wire material patched, with the radius it took */
const done = new WeakMap<THREE.Material, number>();

/** The pixel's size for the view about to draw a wire (the main view, a mirror, the reflection probe) */
function pixelForView(renderer: THREE.WebGLRenderer, _scene: THREE.Scene, camera: THREE.Camera): void {
  const target = renderer.getRenderTarget();
  const h = target ? target.height : renderer.getDrawingBufferSize(_size).y;
  const p11 = camera.projectionMatrix.elements[5];
  if (h > 0 && p11 > 0) pixelAngle.value = 2 / (p11 * h);
}

/** The median shortest and longest world-space edges of the mesh's triangles (at most 4000 sampled) */
function edgeMedians(mesh: THREE.Mesh): { shortM: number; longM: number } | null {
  const g = mesh.geometry;
  const p = g.getAttribute("position");
  if (!p) return null;
  const index = g.index;
  const tris = Math.floor((index ? index.count : p.count) / 3);
  if (tris === 0) return null;
  mesh.updateWorldMatrix(true, false);
  const mw = mesh.matrixWorld;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const step = Math.max(1, Math.floor(tris / 4000));
  const shorts: number[] = [];
  const longs: number[] = [];
  for (let t = 0; t < tris; t += step) {
    a.fromBufferAttribute(p, index ? index.getX(t * 3) : t * 3).applyMatrix4(mw);
    b.fromBufferAttribute(p, index ? index.getX(t * 3 + 1) : t * 3 + 1).applyMatrix4(mw);
    c.fromBufferAttribute(p, index ? index.getX(t * 3 + 2) : t * 3 + 2).applyMatrix4(mw);
    const e = [a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)].sort((x, y) => x - y);
    shorts.push(e[0]);
    longs.push(e[2]);
  }
  shorts.sort((x, y) => x - y);
  longs.sort((x, y) => x - y);
  return { shortM: shorts[shorts.length >> 1], longM: longs[longs.length >> 1] };
}

const VERTEX_PARS = /* glsl */ `
uniform float uLcWirePixel;
uniform float uLcWireRadius;
varying float vLcWireCover;`;

const VERTEX_GROW = /* glsl */ `
#include <begin_vertex>
{
	// The tube's radius here, at least half a pixel's width: pushed out along the normal (in world metres)
	vec4 lcWireWorld = modelMatrix * vec4( transformed, 1.0 );
	float lcWireDepth = max( - ( viewMatrix * lcWireWorld ).z, 0.01 );
	float lcWireR = max( uLcWireRadius, 0.5 * ${MIN_PX.toFixed(2)} * lcWireDepth * uLcWirePixel );
	float lcWireScale = max( length( mat3( modelMatrix ) * objectNormal ), 1e-6 );
	transformed += objectNormal * ( ( lcWireR - uLcWireRadius ) / lcWireScale );
	vLcWireCover = uLcWireRadius / lcWireR;
}`;

/** Makes `mesh` a wire if its material and geometry say it is one; returns the radius it took (m), or null */
export function applyWireAa(mesh: THREE.Mesh): number | null {
  if (!wireAaRequested() || !mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || Array.isArray(mesh.material)) return null;
  const mat = mesh.material as THREE.MeshStandardMaterial;
  if (!mat.isMeshStandardMaterial || !WIRE_RE.test(mat.name ?? "") || mat.alphaTest > 0) return null;
  // Another mesh drawing with a wire's material draws as that wire (the patch is the material's): it sets the pixel's
  // size for its own views too, or it read whichever view a wire drew in last
  const taken = done.get(mat);
  if (taken !== undefined) {
    mesh.onBeforeRender = pixelForView;
    return taken;
  }
  if (!mesh.geometry.getAttribute("normal")) return null;
  const m = edgeMedians(mesh);
  if (!m || !(m.shortM < THIN_M) || !(m.longM > LONG_M)) return null;
  const radius = { value: Math.max(0.002, m.shortM * RADIUS_PER_EDGE) };
  done.set(mat, radius.value);
  mat.transparent = true;
  mat.depthWrite = true;
  chainShaderPatch(mat, "wire-aa-v1", (shader) => {
    shader.uniforms.uLcWirePixel = pixelAngle;
    shader.uniforms.uLcWireRadius = radius;
    shader.vertexShader = patchShader(
      shader.vertexShader,
      [
        ["#include <common>", `#include <common>${VERTEX_PARS}`],
        ["#include <begin_vertex>", VERTEX_GROW],
      ],
      "wire aa vertex"
    );
    shader.fragmentShader = patchShader(
      shader.fragmentShader,
      [
        ["#include <common>", "#include <common>\nvarying float vLcWireCover;"],
        ["#include <color_fragment>", "#include <color_fragment>\n\tdiffuseColor.a *= vLcWireCover;"],
      ],
      "wire aa fragment"
    );
  });
  applyNodePatch("wire-aa", mat, { pixel: pixelAngle, radius, minPx: MIN_PX });
  mesh.onBeforeRender = pixelForView;
  return radius.value;
}
