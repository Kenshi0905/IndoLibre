/**
 * The deforming tyre's shape, one vertex at a time: the maths `tyre-deformation.ts` (DEFORM_GLSL) and
 * `webgpu/car-tyres.ts` (its TSL) transcribe, written here in plain numbers so the suites can run it on the real tyre
 * meshes (scripts/verify/verify-tyre-shape.ts). The three must stay the same maths: change them together.
 *
 * Frames as the shader's: the spin about the axle (local X) is undone first, so the tyre deforms in its carrier frame
 * (the steered, cambered wheel, not spinning), with the hub at the origin; the result is spun back.
 *
 * The tyre's cross-section, from the mesh (`tyreProfileRadii`): the bead (its innermost radius, held to the rim), the
 * shoulder (the top of the sidewall's face) and the crown (its outermost radius); t = (r − bead) / (crown − bead) is how
 * far up the section a vertex is, 0 at the bead, 1 on the crown. Every weight below is 0 at the bead: it never moves.
 *
 * In order:
 *  - wind-up: the fore-aft carcass deflection turns the tread band about the axle against the rim, by t × the angle.
 *  - lean: the lateral carcass deflection leans the section sideways, by t × the offset, around the patch (w).
 *  - radial squash: each vertex's ray from the axle meets the road (the plane under the hub plus the profile across and
 *    along the tread) at ρ. Down to the shoulder, a vertex past the road is moved in along its ray onto it (the tread
 *    flattens: the footprint is the tread the road reaches, never wider than the tyre); below the shoulder, the
 *    sidewall is remapped about the bead, r' = bead + (r − bead)(1 − δ / (shoulder − bead)), once the road reaches the
 *    shoulder (δ = how far it does), so the sidewall shortens instead of folding onto the road. The overlap eases in
 *    (a softplus) over PATCH_EDGE_SOFTNESS_M on the tread, so the patch's edges are a smooth curve, and more gradually
 *    down the sidewall (SIDEWALL_SOFTNESS_SHARE); no vertex moves in by more than SQUASH_CAP_SHARE of the section. The
 *    road along a ray is taken where the ray meets the plane, then the profile there.
 *  - sidewall bow: an inextensible sidewall of height H whose chord shortens by δ bows out by √(3c(H − c)/8),
 *    c = H − δ; the drawn share SIDEWALL_BOW_SHARE of it, along the axle, × 4t(1 − t) (0 at the bead and on the crown),
 *    with δ the patch's squash falling off past its edge (w). A vertex flattened onto the road is not bowed.
 *  - a last guard lifts anything still under the road onto it.
 *  - normals: the sidewall's tilt from its remap and its bow, and the flattened tread's turned to the road's.
 */

/** The overlap eases in over about this much (m): the softplus's scale at the patch's edges */
export const PATCH_EDGE_SOFTNESS_M = 0.0015;
/**
 * Down the sidewall the squash eases in over this share more of the depth under the shoulder: a sidewall ring starts
 * to shorten gradually where the road comes up to the shoulder, not with a corner
 */
export const SIDEWALL_SOFTNESS_SHARE = 0.25;
/** No vertex is moved in by more than this share of the section's height (crown − bead) */
export const SQUASH_CAP_SHARE = 0.45;
/** The share of an inextensible sidewall's bow that is drawn (the carcass stretches, the section is already curved) */
export const SIDEWALL_BOW_SHARE = 0.5;
/** A vertex this far out of the tyre's widest (|x| / the widest |x| on its side) is on a sidewall's face */
const SIDEWALL_FACE_SHARE = 0.93;

/** The tyre's cross-section radii (m, mesh-local about the axle X) */
export interface TyreProfileRadii {
  /** Innermost radius: where the tyre sits on the rim */
  beadM: number;
  /** The top of the sidewall's face: the highest radius at the tyre's widest */
  shoulderM: number;
  /** Outermost radius: the crown */
  outerM: number;
}

interface GeometryLike {
  getAttribute(name: "position"): { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number } | undefined;
  index: { count: number; getX(i: number): number } | null;
}

/**
 * The bead, shoulder and crown of a tyre mesh from the positions its triangles use (no normals: a model's own and the
 * suites' read the same; a rim sharing the tyre's vertex buffer is not counted). A mesh without a sidewall face or a
 * bead well inside its crown falls back to an F1 18" section's shares; one without positions to that section of
 * `fallbackOuterM`.
 */
export function tyreProfileRadii(geometry: GeometryLike, fallbackOuterM = 0): TyreProfileRadii {
  const pos = geometry.getAttribute("position");
  const index = geometry.index;
  const count = !pos ? 0 : index ? index.count : pos.count;
  const at = (k: number) => (index ? index.getX(k) : k);
  let bead = Infinity;
  let outer = 0;
  let widestPos = 0;
  let widestNeg = 0;
  for (let k = 0; k < count; k++) {
    const i = at(k);
    const r = Math.hypot(pos!.getY(i), pos!.getZ(i));
    bead = Math.min(bead, r);
    outer = Math.max(outer, r);
    const x = pos!.getX(i);
    if (x > 0) widestPos = Math.max(widestPos, x);
    else widestNeg = Math.max(widestNeg, -x);
  }
  let shoulder = 0;
  for (let k = 0; k < count; k++) {
    const i = at(k);
    const x = pos!.getX(i);
    const widest = x > 0 ? widestPos : widestNeg;
    if (widest > 0 && Math.abs(x) >= SIDEWALL_FACE_SHARE * widest) {
      shoulder = Math.max(shoulder, Math.hypot(pos!.getY(i), pos!.getZ(i)));
    }
  }
  if (!(outer > 0)) outer = fallbackOuterM;
  // A section of plausible proportions, else the usual 18" F1 one
  if (!Number.isFinite(bead) || bead < 0.5 * outer || bead > 0.9 * outer) bead = 0.7 * outer;
  if (!(shoulder > bead + 0.3 * (outer - bead)) || shoulder > outer - 0.05 * (outer - bead)) {
    shoulder = bead + 0.65 * (outer - bead);
  }
  return { beadM: bead, shoulderM: shoulder, outerM: outer };
}

interface V3 {
  x: number;
  y: number;
  z: number;
}
interface V4 extends V3 {
  w: number;
}

/** The deformation's uniforms by name, as tyre-deformation.ts hands them to the shader */
export type TyreShapeUniforms = Record<string, { value: unknown }>;

/** softplus with scale k, overflow-safe: ≈ max(x, 0), eased over about k */
export function softplus(x: number, k: number): number {
  return Math.max(x, 0) + k * Math.log1p(Math.exp(-Math.abs(x) / k));
}

/** tyreRoadSide: one side of a road profile at u >= 0, [height, slope] */
function roadSide(u: number, ab: V4, endU: number, endE: number): [number, number] {
  if (u <= ab.x) {
    const k = ab.y / Math.max(ab.x, 1e-4);
    return [k * u, k];
  }
  if (u <= ab.z) {
    const k = (ab.w - ab.y) / Math.max(ab.z - ab.x, 1e-4);
    return [ab.y + k * (u - ab.x), k];
  }
  if (u <= endU) {
    const k = (endE - ab.w) / Math.max(endU - ab.z, 1e-4);
    return [ab.w + k * (u - ab.z), k];
  }
  return [endE, 0];
}

/** tyreRoadProfile: the road's height above the plane at carrier coordinate t, and its slope */
export function roadProfile(t: number, neg: V4, pos: V4, ends: V4): [number, number] {
  if (t < 0) {
    const [e, k] = roadSide(-t, neg, ends.x, ends.y);
    return [e, -k];
  }
  return roadSide(t, pos, ends.z, ends.w);
}

function normalize(v: V3, fallback: V3): V3 {
  const l2 = v.x * v.x + v.y * v.y + v.z * v.z;
  if (l2 <= 1e-12) return { ...fallback };
  const s = 1 / Math.sqrt(l2);
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

/** One vertex's deformation, and what the suites read of it */
export interface TyreShapeVertex {
  /** Deformed mesh-local position and normal */
  p: V3;
  n: V3;
  /** How far up the section it is (0 bead, 1 crown) */
  t: number;
  /** How much it was flattened onto the road (0..1) */
  flat: number;
}

/**
 * The deformed mesh-local position and normal of one tyre vertex (`tyreDeform` in DEFORM_GLSL), from the uniforms
 * tyre-deformation.ts writes
 */
export function deformTyreVertex(u: TyreShapeUniforms, pos: V3, nrm: V3): TyreShapeVertex {
  const num = (name: string) => u[name].value as number;
  const vec = (name: string) => u[name].value as V4;
  const spin = num("uSpinAngle");
  const squash = num("uDeflection");
  const profile = vec("uTyreProfile");
  const plane = vec("uRoadPlane");
  const lean = vec("uLean");
  const windup = num("uWindup");
  const patch = vec("uPatch");
  const bead = profile.x;
  const shoulder = profile.y;
  const H = Math.max(profile.z - bead, 1e-3);
  const contact = patch.z;

  const c = Math.cos(spin);
  const s = Math.sin(spin);
  // Carrier (non-spinning wheel) frame: Rx(theta) * local
  const p = { x: pos.x, y: c * pos.y - s * pos.z, z: s * pos.y + c * pos.z };
  let n = { x: nrm.x, y: c * nrm.y - s * nrm.z, z: s * nrm.y + c * nrm.z };
  const r0 = Math.max(Math.hypot(p.y, p.z), 1e-6);
  const t = Math.min(1, Math.max(0, (r0 - bead) / H));
  const side = pos.x >= 0 ? 1 : -1;

  // Wind-up: the tread band turned about the axle against the rim
  const a = windup * t;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  [p.y, p.z] = [ca * p.y - sa * p.z, sa * p.y + ca * p.z];
  [n.y, n.z] = [ca * n.y - sa * n.z, sa * n.y + ca * n.z];

  // Patch weight: 1 across the contact patch (patch.x its half-angle), a Gaussian of the angle past its edge
  const nyz = Math.max(Math.hypot(plane.y, plane.z), 1e-6);
  const downY = -plane.y / nyz;
  const downZ = -plane.z / nyz;
  const ang = Math.acos(Math.min(1, Math.max(-1, (p.y * downY + p.z * downZ) / r0)));
  const past = Math.max(ang - patch.x, 0) / patch.y;
  const w = Math.exp(-past * past);

  // Lean: the section leans with the lateral carcass deflection around the patch
  p.x += lean.x * t * w;
  p.y += lean.y * t * w;
  p.z += lean.z * t * w;

  // The road along the vertex's ray from the axle: the plane plus the profile across and along the tread
  const r = Math.max(Math.hypot(p.y, p.z), 1e-6);
  const dirY = p.y / r;
  const dirZ = p.z / r;
  const cosPhi = -(plane.y * dirY + plane.z * dirZ);
  const cosRay = Math.max(cosPhi, 0.05);
  const across = roadProfile(p.x, vec("uAcrossNeg"), vec("uAcrossPos"), vec("uAcrossEnds"));
  const hx = plane.x * p.x - plane.w - across[0];
  const along = roadProfile((hx / cosRay) * dirZ, vec("uAlongNeg"), vec("uAlongPos"), vec("uAlongEnds"));
  const reach = (hx - along[0]) / cosRay;

  // Radial squash: the tread down to the shoulder onto the road, the sidewall about the bead once the road reaches it
  const top = Math.max(r, shoulder);
  const soft = PATCH_EDGE_SOFTNESS_M + SIDEWALL_SOFTNESS_SHARE * Math.max(shoulder - r, 0);
  const over = Math.min(softplus(top - reach, soft), SQUASH_CAP_SHARE * H) * contact;
  const scale = 1 - over / Math.max(top - bead, 1e-3);
  const r1 = bead + (r - bead) * scale;
  p.y = dirY * r1;
  p.z = dirZ * r1;
  // How much of it was flattened onto the road: a tread vertex the road reached
  const flat = r >= shoulder ? contact / (1 + Math.exp(Math.min(Math.max(-(r - reach) / PATCH_EDGE_SOFTNESS_M, -30), 30))) : 0;

  // Sidewall bow along the axle, from the patch's squash (falling off past its edge)
  const sq = Math.min(squash * w, SQUASH_CAP_SHARE * H);
  const chord = H - sq;
  const bowM = SIDEWALL_BOW_SHARE * Math.sqrt(Math.max((3 * chord * (H - chord)) / 8, 0));
  const keep = 1 - flat;
  p.x += side * bowM * 4 * t * (1 - t) * keep;

  // Anything still under the road (the profile under its new place) is lifted onto it
  const height = plane.x * p.x + plane.y * p.y + plane.z * p.z - plane.w - across[0] - along[0];
  const lift = Math.max(-height, 0) * contact;
  p.x += plane.x * lift;
  p.y += plane.y * lift;
  p.z += plane.z * lift;

  // Normals. The sidewall's remap shortens it radially (its radial component grows by 1 / scale)...
  const radial = n.y * dirY + n.z * dirZ;
  const stretch = r >= shoulder ? 0 : 1 / Math.max(scale, 0.2) - 1;
  // ...and its bow tilts it (the bow's slope up the section, d/dr' of side · bow · 4t(1 − t))
  const slope = (side * bowM * 4 * (1 - 2 * t) * keep) / (H * Math.max(r >= shoulder ? 1 : scale, 0.2));
  const dr = radial * stretch - n.x * slope;
  n = normalize({ x: n.x, y: n.y + dirY * dr, z: n.z + dirZ * dr }, n);
  // The flattened tread faces the road (its slopes across and along)
  const surf = normalize({ x: across[1] - plane.x, y: -plane.y, z: along[1] - plane.z }, { x: -plane.x, y: -plane.y, z: -plane.z });
  n = normalize(
    { x: n.x + (surf.x - n.x) * flat, y: n.y + (surf.y - n.y) * flat, z: n.z + (surf.z - n.z) * flat },
    surf
  );

  // Back to mesh-local space: Rx(-theta)
  return {
    p: { x: p.x, y: c * p.y + s * p.z, z: -s * p.y + c * p.z },
    n: normalize({ x: n.x, y: c * n.y + s * n.z, z: -s * n.y + c * n.z }, nrm),
    t,
    flat,
  };
}
