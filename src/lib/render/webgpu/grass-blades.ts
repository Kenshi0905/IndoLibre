import * as TSL from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { tileAtlasAt } from "./tile-atlas";
import { previousFromPlaced } from "./material-hooks";
// Types only: the arguments come in from the GLSL-side module
import type { GrassBladeArgs } from "../grass-edge";

/*
 * Ultra's trackside grass blades (grass-edge.ts) on WebGPU: each clump's blades placed, bent and coloured in the
 * vertex and fragment stages. A blade is a circular arc of its own length, leaning a little at rest; where the off-road
 * map's green says a tyre ran over it (offroad-map.ts) it lies down along the road's direction, and stands back up as
 * that fades. Past the fade distance each clump collapses at its own share of it (its rank), a dither in place of a
 * cut-off line.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const { attribute, cameraPosition, cameraViewMatrix, cos, float, floor, fract, length, max, mix, normalize, reference, sin, smoothstep, step, varying, vec2, vec3, vec4 } =
  TSL as N;

const hash = (n: N): N => fract(sin(n).mul(43758.5453));

/** A clump's blade height range (m): verges are cut short */
const HEIGHT_M: readonly [number, number] = [0.07, 0.17];
/** A blade's half width at its root (m), and a clump's spread (m) */
const HALF_WIDTH_M = 0.0045;
const SPREAD_M = 0.07;
/** Lean at rest (rad), and when flattened */
const LEAN_REST: readonly [number, number] = [0.1, 0.45];
const LEAN_FLAT = 1.45;

registerNodePatch("grass-blades", (classic, ...args) => {
  const a = args[0] as GrassBladeArgs;
  const material = classic as unknown as { positionNode: N; normalNode: N; colorNode: N };
  const blade = attribute("blade", "vec4");
  const clump = attribute("clump", "vec4");
  const t = blade.x;
  const side = blade.y;
  const facing = blade.z;
  const own = blade.w;
  const root = clump.xyz;
  const rank = fract(clump.w);
  const dir = floor(clump.w).mul((2 * Math.PI) / 1000);
  const seed = rank.mul(97.0).add(own.mul(13.0));

  // How flat the clump lies (the off-road map's green at its root)
  const grassOn = reference("value", "float", a.offroad.uGrass).greaterThan(0.5);
  const flat = grassOn.select(tileAtlasAt(a.offroad, root.xz).g, float(0.0));

  // The dithered distance fade: a clump past its share of the fade collapses to its root
  const dist = length(root.sub(cameraPosition));
  const keep = float(1.0).sub(smoothstep(a.fade[0], a.fade[1], dist));
  const shown = step(rank, keep);

  const h = mix(HEIGHT_M[0], HEIGHT_M[1], hash(seed.add(1.7))).mul(shown);
  const spin = facing.add(rank.mul(40.0));
  const spread = vec2(cos(spin.mul(2.3)), sin(spin.mul(2.3))).mul(hash(seed.add(4.1)).mul(SPREAD_M));
  // Lean: a random direction at rest, along the road (either way) when flattened
  const restDir = hash(seed.add(8.3)).mul(2 * Math.PI);
  const roadDir = dir.add(step(0.5, hash(seed.add(2.9))).mul(Math.PI));
  const lean = normalize(mix(vec2(cos(restDir), sin(restDir)), vec2(cos(roadDir), sin(roadDir)), flat).add(vec2(1e-4, 0.0)));
  const theta = max(mix(mix(LEAN_REST[0], LEAN_REST[1], hash(seed.add(5.5))), LEAN_FLAT, flat), 0.05);
  // The blade as an arc of length h*t bending by theta over its length
  const arc = theta.mul(t);
  const up = sin(arc).div(theta).mul(h);
  const out = float(1.0).sub(cos(arc)).div(theta).mul(h);
  const across = vec2(sin(spin).negate(), cos(spin));
  const w = float(1.0).sub(t).mul(HALF_WIDTH_M).mul(side).mul(shown);
  const xz = root.xz.add(spread.mul(shown)).add(across.mul(w)).add(lean.mul(out));
  material.positionNode = vec3(xz.x, root.y.add(up), xz.y);
  previousFromPlaced(classic as unknown as Parameters<typeof previousFromPlaced>[0]);

  // Lit as the ground they stand in: the ground's up for every blade, so the sun, the moon, the sky and the headlights
  // fall on them as on the verge round them (a blade's own face, lit at a low moon or in a beam, glowed white on one
  // side and went black on the other)
  material.normalNode = normalize(cameraViewMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz);

  // Colour: the verge's own, a little darker at the root, varied per clump, paler tips, flattened blades show their sheen
  const base = reference("value", "color", a.colour);
  const vary = mix(0.85, 1.12, hash(seed.add(3.3)));
  const tint = mix(vec3(1.0), vec3(1.15, 1.1, 0.8), smoothstep(0.6, 1.0, t).mul(hash(seed.add(6.6)).mul(0.5)));
  const ao = mix(0.68, 1.0, t);
  const shade = varying(vary.mul(ao).mul(flat.mul(0.15).add(1.0)));
  material.colorNode = vec4(base.mul(tint).mul(shade), 1.0);
  return "v1";
});
