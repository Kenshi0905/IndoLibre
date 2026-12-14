import * as THREE from "three/webgpu";
import {
  D_GGX,
  F_Schlick,
  If,
  V_GGX_SmithCorrelated,
  abs,
  attribute,
  clamp,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  faceDirection,
  float,
  fwidth,
  length,
  mat2,
  materialReference,
  materialRoughness,
  max,
  min,
  mix,
  normalView,
  normalWorldGeometry,
  normalize,
  positionView,
  positionViewDirection,
  positionWorld,
  pow,
  reference,
  roughness,
  saturate,
  smoothstep,
  sqrt,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { clearSteps, hookStep, isSunLight, perBuild, wrapModel, type LightingModelLike, type ReflectedLight } from "./material-hooks";
import { perturbNormal, rainSplash, valueNoise, type F, type V2, type V3 } from "./world-noise";
import { wetMrtFor } from "./wet-mrt";

/**
 * A circuit's water texture's share of the colour, a deep water's own colour added (linear), water's roughness, and
 * the share of the sky's reflection kept (the harbour's light grey sky swamped the water's colour at every grazing view).
 * The painted texture is a bright shallow-water caustic: a quarter of it over a dark blue-green body reads as deep
 * harbour water, and the reflection (the sky's, the traced scene's) carries the rest by its Fresnel
 */
const CIRCUIT_WATER_ALBEDO = 0.26;
const CIRCUIT_WATER_SKY = 0.8;
const CIRCUIT_WATER_TINT: readonly [number, number, number] = [0.002, 0.011, 0.016];
const CIRCUIT_WATER_ROUGHNESS = 0.03;

/*
 * The flat scenery's detail (scenery-detail.ts, "scenery-detail-v1") on WebGPU: world-noise weathering on roofs and
 * buildings, leaf clumps and bark on the trees, and the lake's wind waves, rain rings and sun glitter.
 * One graph per kind (the GLSL defines), the shared `{ value }` objects read as references.
 */

type Value<T> = { value: T };
export type SceneryNodeKind = "TREE" | "ROOF" | "BUILDING" | "WATER" | "PAINT";

interface SceneryArgs {
  kind: SceneryNodeKind;
  treeShading: boolean;
  baseY: number;
  scenery: { uSceneryDetail: Value<number>; uSceneryTime: Value<number> };
  wet: { uWetness: Value<number>; uRainIntensity: Value<number>; uWetTime: Value<number> };
  /**
   * A circuit's textured water drawn as the lake (Ultra, circuit-water.ts): its texture darkened to water's colour and
   * its roughness water's, whatever the model's material says
   */
  circuitWater?: boolean;
}

interface SceneryState {
  detail: F;
  lost: F;
  gust: F;
  oct: V3;
  /** The bump's height (trees and the lake), for the normal */
  height: F;
}

const state = perBuild<SceneryState>();

registerNodePatch("scenery-detail", (material, ...args) => {
  const a = args[0] as SceneryArgs;
  const { kind } = a;
  clearSteps(material);
  (material as THREE.Material & Record<string, unknown>).lcSceneryBaseY = a.baseY;
  const f = (v: Value<number>) => reference("value", "float", v) as unknown as F;
  const tree = kind === "TREE";
  const water = kind === "WATER";
  const walls = kind === "ROOF" || kind === "BUILDING";

  hookStep(material, "setupDiffuseColor", {
    after: (self) => {
      const sceneryDetail = f(a.scenery.uSceneryDetail);
      const time = f(a.scenery.uSceneryTime);
      const N = normalWorldGeometry;
      const P = positionWorld;
      const dist = length(positionView);
      // Detail fades out with distance, where it would only shimmer
      const detail = sceneryDetail.mul(float(1.0).sub(smoothstep(60.0, 220.0, dist))).toVar();
      const col = diffuseColor.rgb.toVar();
      let lost: F = float(0.0);
      let gust: F = float(0.0);
      let oct: V3 = vec3(0.0);
      if (tree) {
        // Leaf clumps / bark: two octaves, the height folded in so the canopy's sides vary too
        const q = P.xz.add(vec2(0.37, -0.61).mul(P.y));
        col.mulAssign(detail.mul(valueNoise(q.div(0.9)).mul(0.2).add(valueNoise(q.div(2.7)).mul(0.12))).add(1.0));
      } else if (walls) {
        // Weathering: triplanar world noise, plus vertical streaks on the walls
        If(detail.greaterThan(0.0), () => {
          const w0 = pow(abs(N), vec3(4.0));
          const w = w0.div(w0.x.add(w0.y).add(w0.z)).toVar();
          const grime0 = w.x
            .mul(valueNoise(vec2(P.z, P.y).div(1.7)))
            .add(w.y.mul(valueNoise(P.xz.div(1.7))))
            .add(w.z.mul(valueNoise(P.xy.div(1.7))));
          const streak = valueNoise(vec2(P.x.add(P.z).div(0.45), P.y.div(7.0)));
          const grime = grime0.mul(0.6).add(streak.mul(0.4).mul(float(1.0).sub(w.y)));
          col.mulAssign(float(1.0).sub(detail.mul(0.16).mul(smoothstep(-0.3, 0.9, grime))));
        });
        // Faces turned to the ground only see what the dull ground bounces back
        col.mulAssign(mix(1.0, 0.72, float(1.0).sub(smoothstep(-0.6, 0.0, N.y))));
        if (kind === "BUILDING") {
          // Splash-back and grime at the foot
          const baseY = materialReference("lcSceneryBaseY", "float") as unknown as F;
          col.mulAssign(mix(0.7, 1.0, smoothstep(0.0, 8.0, P.y.sub(baseY))));
        }
      } else if (kind === "PAINT") {
        // The paint's wear and grain come from the scanned kerb detail (surface-detail.ts)
        // Wet paint darkens like the asphalt around it
        col.mulAssign(float(1.0).sub(f(a.wet.uWetness).mul(0.22)));
      } else if (water) {
        // Wind waves in three octaves, each faded out once a pixel is too coarse for it; gusts leave calmer patches
        const L = P.xz;
        const fw = max(fwidth(L.x), fwidth(L.y));
        gust = smoothstep(-0.45, 0.55, valueNoise(L.div(160.0).add(vec2(0.0035, 0.002).mul(time)))).mul(0.65).add(0.35).toVar() as unknown as F;
        oct = float(1.0).sub(smoothstep(vec3(0.25), vec3(0.5), vec3(fw).div(vec3(9.0, 3.2, 0.8)))).toVar() as unknown as V3;
        lost = gust.mul(dot(float(1.0).sub(oct.mul(sceneryDetail)), vec3(0.05, 0.06, 0.05))).toVar() as unknown as F;
        col.mulAssign(gust.mul(0.16).add(0.92));
        // A model's water texture is a painting of water, reflections and all: its colour, much darker, stays under
        // the drawn reflections
        if (a.circuitWater) col.assign(col.mul(CIRCUIT_WATER_ALBEDO).add(vec3(...CIRCUIT_WATER_TINT)));
      }
      diffuseColor.assign(vec4(col, diffuseColor.a));
      const h = float(0.0).toVar();
      if (tree) {
        const b = P.xz.add(vec2(0.37, -0.61).mul(P.y));
        const aa = float(1.0).sub(smoothstep(0.25, 0.5, max(fwidth(b.x), fwidth(b.y)).div(0.55)));
        h.assign(float(0.09).mul(valueNoise(b.div(0.55)).mul(0.65).add(valueNoise(b.div(1.6)).mul(0.35))).mul(detail).mul(aa));
      } else if (water) {
        // The lake's wind waves drifting with the gusts, and rain rings close to the camera
        const L = P.xz;
        h.assign(
          float(0.07)
            .mul(oct.x)
            .mul(valueNoise(L.div(9.0).add(vec2(0.035, 0.02).mul(time))))
            .add(float(0.03).mul(oct.y).mul(valueNoise(L.div(3.2).add(vec2(-0.05, 0.06).mul(time)))))
            .add(float(0.01).mul(oct.z).mul(valueNoise(L.div(0.8).sub(vec2(0.05, 0.08).mul(time)))))
            .mul(gust.mul(sceneryDetail))
        );
        const rain = f(a.wet.uRainIntensity);
        If(dist.lessThan(45.0).and(rain.greaterThan(0.02)), () => {
          h.addAssign(rainSplash(L as unknown as V2, f(a.wet.uWetTime), rain).mul(0.004).mul(sceneryDetail).mul(float(1.0).sub(smoothstep(15.0, 45.0, dist))));
        });
      }
      state.set(self, { detail: detail as unknown as F, lost, gust, oct, height: h as unknown as F });
    },
  });

  if (walls || kind === "PAINT" || water) {
    hookStep(material, "setupVariants", {
      before: (self, builder) => {
        const s = state.get(self);
        if (!s) return;
        const r = (self.roughnessNode as F | null) ?? (materialRoughness as unknown as F);
        const P = positionWorld;
        if (walls) {
          self.roughnessNode = clamp(r.add(s.detail.mul(0.1).mul(valueNoise(P.xz.div(3.1).add(P.y.mul(0.2))))), 0.04, 1.0);
        } else if (kind === "PAINT") {
          self.roughnessNode = mix(r, 0.12, f(a.wet.uWetness).mul(0.8));
        } else {
          const rBase = a.circuitWater ? (float(CIRCUIT_WATER_ROUGHNESS) as unknown as F) : r;
          const r1 = min(sqrt(rBase.mul(rBase).add(s.lost.mul(s.lost).mul(0.7))), 0.2);
          // Specular anti-aliasing: the bumped normal's spread across a pixel widens the lobe (from beautiful-water)
          const nx = dFdx(normalView);
          const ny = dFdy(normalView);
          self.roughnessNode = sqrt(r1.mul(r1).add(min(max(dot(nx, nx), dot(ny, ny)).mul(0.32), 0.012)));
          // Ultra's wet reflections trace the water as a mirror
          self.mrtNode = wetMrtFor(builder, float(1.0) as unknown as F, self.roughnessNode as F);
        }
      },
    });
  }

  if (tree || water) {
    // The normal is built when first read, inside its own build, where it can hold no vars or branches: the height
    // comes from the colour step
    hookStep(material, "setupNormal", {
      after: (self, normalIn) => {
        const s = state.get(self);
        if (!s) return normalIn;
        return perturbNormal(positionView as unknown as V3, normalIn as V3, vec2(dFdx(s.height), dFdy(s.height)), faceDirection as unknown as F);
      },
    });
  }

  if (water || a.treeShading) {
    hookStep(material, "setupLightingModel", {
      after: (self, model) => {
        const lm = model as LightingModelLike | null;
        if (!lm) return model;
        if (water) {
          // Sun glitter, adapted from beautiful-water (MIT): a wider GGX lobe finds where the sun's reflection falls,
          // drifting multi-scale noise breaks it into flashes; past ~170 m (and on Low) they average into a soft path
          wrapModel(lm, "direct", (base, input, builder) => {
            base(input, builder);
            const s = state.get(self);
            if (!s || !isSunLight(input.lightNode)) return;
            const sceneryDetail = f(a.scenery.uSceneryDetail);
            const time = f(a.scenery.uSceneryTime);
            const sunL = input.lightDirection as V3;
            // The sun's own colour: nothing on the circuit shades the open lake
            const sunColor = ((input.lightNode as unknown as { colorNode?: V3 }).colorNode ?? (input.lightColor as V3)) as V3;
            const n = normalView;
            const v = positionViewDirection;
            const hv = normalize(v.add(sunL));
            const noL = saturate(dot(n, sunL));
            const noV = max(dot(n, v), 1e-3);
            const noH = saturate(dot(n, hv));
            const voH = saturate(dot(v, hv));
            const r = roughness as unknown as F;
            const alpha = clamp(r.mul(r).mul(2.7).add(0.01), 0.014, 0.088);
            const dTerm = D_GGX({ alpha, dotNH: noH }) as unknown as F;
            const vTerm = V_GGX_SmithCorrelated({ alpha, dotNL: noL, dotNV: noV }) as unknown as F;
            const fTerm = F_Schlick({ f0: vec3(0.02), f90: float(1.0), dotVH: voH }) as unknown as V3;
            const spec0 = dTerm.mul(vTerm).mul(fTerm.x).mul(noL).toVar();
            const spec = spec0.div(spec0.add(1.0));
            const wind = vec2(0.8638, 0.5038);
            const crossW = vec2(-0.5038, 0.8638);
            const L = positionWorld.xz;
            const gp = L.sub(wind.mul(time.mul(0.31))).add(crossW.mul(time.mul(0.047)));
            const guv = vec2(dot(gp, wind).mul(0.72), dot(gp, crossW).mul(1.58));
            const turn = mat2(0.61, -0.79, 0.79, 0.61);
            const g = valueNoise(guv.mul(2.5).add(vec2(7.3, -4.8)))
              .mul(0.26)
              .add(valueNoise(turn.mul(guv).mul(8.8).add(vec2(-13.2, 19.6))).mul(0.47))
              .add(valueNoise(turn.mul(guv).mul(21.5).add(vec2(31.7, -9.1))).mul(0.27))
              .mul(0.5)
              .add(0.5)
              .toVar();
            const gaa = max(fwidth(g).mul(1.45), 0.022);
            const dist = length(positionView);
            const resolved = sceneryDetail.mul(float(1.0).sub(smoothstep(62.0, 175.0, dist)));
            const occ = mix(0.18, smoothstep(float(0.5).sub(gaa), gaa.add(0.69), g), resolved);
            const spark = resolved.mul(smoothstep(float(0.67).sub(gaa), gaa.add(0.83), g));
            const reflected = input.reflectedLight;
            (reflected.directSpecular as V3).addAssign(sunColor.mul(spec.mul(occ.mul(0.28).add(spark.mul(0.72))).mul(s.gust).mul(1.2)));
          });
        }
        wrapModel(lm, "indirect", (base, builder) => {
          base(builder);
          const reflected = (builder.context as unknown as { reflectedLight: ReflectedLight }).reflectedLight;
          if (a.treeShading) {
            // Baked tree occlusion: ambient light only, the sun still reaches what it reaches
            const ao = attribute("sceneryAo", "float");
            (reflected.indirectDiffuse as V3).mulAssign(ao);
            (reflected.indirectSpecular as V3).mulAssign(ao);
          }
          if (water) {
            // The sun's reflection is no brighter than the sky draws the sun: uncapped, it bloomed into a blob
            (reflected.directSpecular as V3).assign(min(reflected.directSpecular as V3, vec3(12.0)));
            if (a.circuitWater) (reflected.indirectSpecular as V3).mulAssign(CIRCUIT_WATER_SKY);
          }
        });
        return lm;
      },
    });
  }

  return `${kind}${a.treeShading ? "-ao" : ""}${a.circuitWater ? "-circuit" : ""}`;
});
