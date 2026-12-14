import * as THREE from "three/webgpu";
import { clamp, exp, float, Fn, max, pow, smoothstep, uniform } from "three/tsl";
import type { HeadlightSpotParams } from "../car-headlights";
import {
  CUTOFF_DEG,
  CUTOFF_SOFT_OVER,
  CUTOFF_SOFT_UNDER,
  CUTOFF_STEP_DEG,
  CUTOFF_STEP_FROM_DEG,
  CUTOFF_STEP_SLOPE,
  FALLOFF_DEG,
  FALLOFF_POWER,
  HOT_BAND_DEG,
  HOT_LEAN_DEG,
  HOT_SHARE,
  HOT_WIDTH_DEG,
  SPREAD_DEG,
  SPREAD_WIDEN,
  STRAY,
  STRAY_H_DEG,
  STRAY_V_DEG,
} from "../headlight-profile";
import { headlightCasters, useHeadlightCasters } from "./headlight-casters";

/*
 * Ultra's shaped headlight (the plan's `beams`): the player's low beam, its light shaped by the low beam's profile
 * (headlight-profile.ts, the same shape WebGL's spots take: a sharp cut-off a little above the axis that steps up on the
 * kerb side, the hot spot just under it, the foreground falling away), and casting a shadow, so the cars ahead and the
 * cones and barriers throw their own shadows down the road at night. One merged lamp at the nose's middle (the two
 * lamps' light, as Low and Medium have it), so one shadow map draws per frame.
 *
 * The profile is worked out per pixel from the light's projected coordinate (the spot's own frustum, as a projected
 * map reads it) through the light's colour node: no texture, so the night costs every lit material one sampled
 * texture less than an IES map did (the circuit's asphalt went past the 16 a stage may have on Ultra at night, and its
 * pipeline failed: the road drew flat). The rung switches the shadow off (its intensity to 0, its map no longer
 * drawn) and keeps the light.
 */

type Node = THREE.Node<"float">;

/** The low beam's relative brightness at `h` degrees right and `v` degrees above the axis (headlight-profile.ts lowBeam) */
function lowBeamNode(h: Node, v: Node): Node {
  const cut = float(CUTOFF_DEG).add(clamp(h.sub(CUTOFF_STEP_FROM_DEG).mul(CUTOFF_STEP_SLOPE), 0, CUTOFF_STEP_DEG));
  const d = cut.sub(v);
  const edge = smoothstep(-CUTOFF_SOFT_OVER, CUTOFF_SOFT_UNDER, d);
  const vert = float(1).div(float(1).add(pow(max(d.sub(HOT_BAND_DEG), 0).div(FALLOFF_DEG), FALLOFF_POWER)));
  const hotX = h.sub(HOT_LEAN_DEG).div(HOT_WIDTH_DEG);
  const wideX = h.div(float(SPREAD_DEG).add(max(d, 0).mul(SPREAD_WIDEN)));
  const stray = float(STRAY)
    .mul(exp(v.mul(v).div(-(STRAY_V_DEG * STRAY_V_DEG))))
    .mul(exp(h.mul(h).div(-(STRAY_H_DEG * STRAY_H_DEG))));
  const shape = exp(hotX.mul(hotX).negate()).mul(HOT_SHARE).add(exp(wideX.mul(wideX).negate()).mul(1 - HOT_SHARE));
  return edge.mul(vert).mul(shape).add(stray.mul(float(1).sub(edge)));
}

/**
 * Shapes a headlight spot light as a low beam: its light times the profile at each lit point's angles off the beam's
 * axis, read from the spot's projected coordinate (its frustum spans the cone: tan of the half-angle across). The up
 * is the world's, as the projection's camera has it
 */
export function shapeHeadlightSpot(light: THREE.SpotLight): void {
  const tanHalf = uniform(Math.tan(light.angle * light.shadow.focus));
  // A TSL function (callable, and a node for the lights' cache key, as three's spot light node wants it)
  (light as THREE.SpotLight & { colorNode: unknown }).colorNode = Fn(([coord]: [THREE.Node<"vec3">]) => {
    const toDeg = tanHalf.mul(57.29578);
    const h = coord.x.mul(2).sub(1).mul(toDeg) as Node;
    const v = coord.y.mul(2).sub(1).mul(toDeg) as Node;
    return lowBeamNode(h, v);
  });
}

const SHADOW_SIZE = 1024;

/** The player's merged headlight: a spot light shaped as a low beam, casting a shadow */
export function makeShapedHeadlight(p: HeadlightSpotParams): THREE.SpotLight {
  const light = new THREE.SpotLight(p.color, p.intensity, p.distance, p.angle, p.penumbra, p.decay);
  shapeHeadlightSpot(light);
  light.castShadow = true;
  light.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
  light.shadow.camera.near = 0.4;
  light.shadow.camera.far = p.distance;
  light.shadow.bias = -0.0006;
  light.shadow.normalBias = 0.03;
  light.shadow.radius = 2;
  // The circuit's static casters drawn as two merged stand-ins in its shadow (headlight-casters.ts)
  useHeadlightCasters(light.shadow.camera);
  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile")) {
    (window as unknown as { __lcHeadlightCasters?: unknown }).__lcHeadlightCasters = headlightCasters;
  }
  return light;
}
