/**
 * Shared physics-node detection and triangle-topology verification for track GLB build scripts
 * (scripts/tracks/compress-track-glb.mjs and scripts/tracks/simplify-ac-glb.mjs).
 *
 * Mirrors the nodes TrackColliderQuery.fromTrackRoot and TrackWallQuery.fromTrackRoot load as colliders:
 *   - Track_Collider_* / Track_Surface_* node names
 *   - extras.collider, extras.hidden, extras.keepShape, extras.surface
 *   - Visual barriers named in sibling track_data.json (`metadata.mesh.barrierMeshes` and
 *     `metadata.mesh.barrierAreas[].meshes`), matching exact names and `<name>_chunk<N>` parts.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Loads visual barrier mesh names from a sibling `track_data.json` beside `glbPath`, if present.
 * Returns an empty array for standalone GLBs or track data without barrier metadata.
 */
export function loadBarrierNames(glbPath) {
  if (!glbPath) return [];
  const trackDataPath = path.join(path.dirname(glbPath), "track_data.json");
  if (!existsSync(trackDataPath)) return [];
  const data = JSON.parse(readFileSync(trackDataPath, "utf8"));
  const mesh = data?.metadata?.mesh;
  if (!mesh) return [];
  const names = [
    ...(Array.isArray(mesh.barrierMeshes) ? mesh.barrierMeshes : []),
    ...(Array.isArray(mesh.barrierAreas)
      ? mesh.barrierAreas.flatMap((area) => (Array.isArray(area?.meshes) ? area.meshes : []))
      : []),
  ];
  return [...new Set(names.filter((name) => typeof name === "string" && name.length > 0))];
}

/** Matches a barrier name or its exported `<name>_chunk<N>` parts (same rule as TrackWallQuery.fromTrackRoot). */
export function matchesBarrierName(name, barrierNames) {
  if (!name || !barrierNames || barrierNames.length === 0) return false;
  return barrierNames.some(
    (b) => name === b || (name.startsWith(`${b}_chunk`) && /^\d+$/.test(name.slice(b.length + 6)))
  );
}

/** Whether a glTF node is a physics collider, tagged surface, kept-shape kerb, or visual barrier. */
export function isPhysicsNode(node, barrierNames = []) {
  const name = node.getName() ?? "";
  const extras = node.getExtras() ?? {};
  return (
    /^Track_(Collider|Surface)_/.test(name) ||
    Boolean(extras.collider || extras.hidden || extras.keepShape || extras.surface) ||
    matchesBarrierName(name, barrierNames)
  );
}

/** All glTF meshes under any physics node (the node itself or any descendant). */
export function collectPhysicsMeshes(doc, barrierNames = []) {
  const meshes = new Set();
  const walk = (node, inPhysics) => {
    const phys = inPhysics || isPhysicsNode(node, barrierNames);
    if (phys && node.getMesh()) meshes.add(node.getMesh());
    for (const child of node.listChildren()) walk(child, phys);
  };
  for (const scene of doc.getRoot().listScenes()) {
    for (const node of scene.listChildren()) walk(node, false);
  }
  return meshes;
}

function compareTuples(a, aOff, b, bOff, len) {
  for (let i = 0; i < len; i++) {
    const diff = a[aOff + i] - b[bOff + i];
    if (diff !== 0) return diff;
  }
  return 0;
}

function compareCyclicRotation(verts, rA, rB, stride) {
  for (let k = 0; k < 3; k++) {
    const c = compareTuples(verts, ((rA + k) % 3) * stride, verts, ((rB + k) % 3) * stride, stride);
    if (c !== 0) return c;
  }
  return 0;
}

/**
 * Collects per-primitive world-space triangle topology and the exact attributes physics reads (`POSITION`, and
 * `TEXCOORD_0` for the kerb ripple's u) for every physics node, keyed by `<nodePath>[<primIndex>]`. Normals and
 * tangents are left out: TrackColliderQuery works its normals out from the positions and never reads them.
 *
 * Each triangle is canonicalized among its 3 cyclic vertex rotations `(v0, v1, v2)`, `(v1, v2, v0)`, `(v2, v0, v1)`
 * so winding flips are never masked, and triangles are sorted lexicographically so triangle reordering does not
 * register as a change.
 */
export function collectPhysicsTriangles(doc, barrierNames = []) {
  const out = new Map();
  const walk = (node, nodePath, inPhysics) => {
    const phys = inPhysics || isPhysicsNode(node, barrierNames);
    const mesh = node.getMesh();
    if (phys && mesh) {
      const m = node.getWorldMatrix();
      const prims = mesh.listPrimitives();
      for (let pi = 0; pi < prims.length; pi++) {
        const prim = prims[pi];
        const key = `${nodePath}[${pi}]`;
        const mode = prim.getMode();
        const posAcc = prim.getAttribute("POSITION");
        const uvAcc = prim.getAttribute("TEXCOORD_0");
        const hasUv = Boolean(uvAcc);

        if (mode !== 4 || !posAcc) {
          out.set(key, {
            mode,
            hasUv,
            triCount: 0,
            stride: 0,
            data: new Float64Array(0),
            order: new Int32Array(0),
          });
          continue;
        }

        const idxAcc = prim.getIndices();
        const idxArr = idxAcc ? idxAcc.getArray() : null;
        const count = idxArr ? idxArr.length : posAcc.getCount();
        const triCount = Math.floor(count / 3);
        const stride = 3 + (hasUv ? 2 : 0);
        const triStride = stride * 3;
        const data = new Float64Array(triCount * triStride);
        const verts = new Float64Array(triStride);
        const posEl = [0, 0, 0];
        const uvEl = [0, 0];

        for (let t = 0; t < triCount; t++) {
          for (let v = 0; v < 3; v++) {
            const vi = idxArr ? idxArr[t * 3 + v] : t * 3 + v;
            let off = v * stride;
            posAcc.getElement(vi, posEl);
            const [x, y, z] = posEl;
            verts[off++] = m[0] * x + m[4] * y + m[8] * z + m[12];
            verts[off++] = m[1] * x + m[5] * y + m[9] * z + m[13];
            verts[off++] = m[2] * x + m[6] * y + m[10] * z + m[14];
            if (hasUv) {
              uvAcc.getElement(vi, uvEl);
              verts[off++] = uvEl[0];
              verts[off++] = uvEl[1];
            }
          }

          let bestRot = 0;
          if (compareCyclicRotation(verts, 1, bestRot, stride) < 0) bestRot = 1;
          if (compareCyclicRotation(verts, 2, bestRot, stride) < 0) bestRot = 2;

          const dstBase = t * triStride;
          for (let k = 0; k < 3; k++) {
            const srcBase = ((bestRot + k) % 3) * stride;
            const outBase = dstBase + k * stride;
            for (let s = 0; s < stride; s++) data[outBase + s] = verts[srcBase + s];
          }
        }

        const order = new Int32Array(triCount);
        for (let t = 0; t < triCount; t++) order[t] = t;
        order.sort((a, b) => compareTuples(data, a * triStride, data, b * triStride, triStride));

        out.set(key, { mode, hasUv, triCount, stride, data, order });
      }
    }

    const children = node.listChildren();
    for (let ci = 0; ci < children.length; ci++) {
      const child = children[ci];
      walk(child, `${nodePath}/${child.getName() || ""}#${ci}`, phys);
    }
  };

  const scenes = doc.getRoot().listScenes();
  for (let si = 0; si < scenes.length; si++) {
    const children = scenes[si].listChildren();
    for (let ci = 0; ci < children.length; ci++) {
      const child = children[ci];
      walk(child, `scene[${si}]/${child.getName() || ""}#${ci}`, false);
    }
  }
  return out;
}

/**
 * Verifies that every physics primitive has identical triangle topology (including winding order) and bit-exact
 * world-space positions and `TEXCOORD_0`.
 */
export function comparePhysicsTriangles(before, after) {
  if (before.size !== after.size) {
    return {
      ok: false,
      maxError: Infinity,
      reason: `physics primitive count changed (${before.size} -> ${after.size})`,
    };
  }

  let maxError = 0;
  let firstMismatch = null;

  for (const [key, bPrim] of before) {
    const aPrim = after.get(key);
    if (!aPrim) {
      return { ok: false, maxError: Infinity, reason: `missing physics primitive ${key}` };
    }
    if (bPrim.mode !== aPrim.mode) {
      return {
        ok: false,
        maxError: Infinity,
        reason: `${key}: primitive mode changed (${bPrim.mode} -> ${aPrim.mode})`,
      };
    }
    if (bPrim.hasUv !== aPrim.hasUv) {
      return {
        ok: false,
        maxError: Infinity,
        reason: `${key}: TEXCOORD_0 ${bPrim.hasUv ? "dropped" : "added"}`,
      };
    }
    if (bPrim.triCount !== aPrim.triCount) {
      return {
        ok: false,
        maxError: Infinity,
        reason: `${key}: triangle count changed (${bPrim.triCount} -> ${aPrim.triCount})`,
      };
    }

    const triStride = bPrim.stride * 3;
    for (let i = 0; i < bPrim.triCount; i++) {
      const bOff = bPrim.order[i] * triStride;
      const aOff = aPrim.order[i] * triStride;
      for (let k = 0; k < triStride; k++) {
        const diff = Math.abs(bPrim.data[bOff + k] - aPrim.data[aOff + k]);
        if (diff !== 0) {
          if (!firstMismatch) firstMismatch = `${key}: triangle/attribute mismatch (diff ${diff})`;
          maxError = Number.isNaN(diff) ? Infinity : Math.max(maxError, diff);
        }
      }
    }
  }

  if (firstMismatch) {
    return { ok: false, maxError, reason: firstMismatch };
  }
  return { ok: true, maxError: 0, reason: "" };
}
