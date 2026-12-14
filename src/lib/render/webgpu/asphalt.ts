import * as THREE from "three/webgpu";
import {
  If,
  Loop,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cross,
  cubeTexture,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  inverseSqrt,
  fwidth,
  length,
  luminance,
  materialReference,
  max,
  min,
  mix,
  normalViewGeometry,
  normalWorld,
  normalize,
  positionView,
  positionWorld,
  pow,
  reference,
  roughness,
  smoothstep,
  sqrt,
  step,
  texture,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { clearSteps, hookStep, perBuild, wrapModel, type LightingModelLike, type ReflectedLight } from "./material-hooks";
import { ownTexture } from "./world-patches";
import { CAVITY_ALBEDO, sdAa, sdCell, sdParallax, sdParallaxDepth, sdSample, sdStreak, type SurfaceNodeArgs } from "./surface-detail";
import { hash, ripples, valueNoise, type F, type V2, type V3 } from "./world-noise";
import { trackState } from "./tile-atlas";
import { wetMrtFor } from "./wet-mrt";
import { lowBeamLite } from "./car-light";

/*
 * The asphalt sheen (asphalt-sheen.ts, "asphalt-sheen-v9") on WebGPU: the rubbered line's darker, smoother band, the
 * scanned aggregate (surface-detail.ts; with parallax on Ultra), and rain in three stages (pores, film, standing water) with raindrop rings and the lamps' streaks in
 * the wet road. The constants and the shared `{ value }` objects come from the GLSL module through applyNodePatch, so
 * the two paths read the same numbers. Adapted from adamikoo's PR #212 (its noise helpers and node layout).
 *
 * The wet road reflects the cars' reflection probe (car-reflection-probe.ts, prefiltered by three/webgpu's PMREM into a
 * mipmapped cube) as the GLSL does; with no probe yet (or reflections off), the sky's environment map. Ultra's traced
 * reflections (post.ts WET_SSR) replace it where they hit.
 */

type Value<T> = { value: T };

export interface AsphaltNodeArgs {
  mask: { texture: THREE.Texture; worldMin: THREE.Vector2; worldSize: THREE.Vector2 };
  quality: { uAsphaltDetail: Value<number>; uPuddleQuality: Value<number> };
  surface: SurfaceNodeArgs;
  /** Ultra's puddle wakes (wet-wakes.ts): ring points laid where wheels ran through standing water */
  wakes: { uWakes: Value<THREE.Vector4[]>; uWakeDirs: Value<THREE.Vector4[]>; uWakeTime: Value<number>; uWakeOn: Value<number>; slots: number; lifeS: number };
  wet: { uWetness: Value<number>; uLineWetness: Value<number>; uRainIntensity: Value<number>; uWetTime: Value<number> };
  water: { uWaterLevel: Value<number>; uLineWaterLevel: Value<number> };
  /** The cars' reflection probe (asphalt-sheen.ts setWetRoadProbe): its map, null until it has filmed a turn */
  probe: { uWetProbe: Value<THREE.Texture | null>; uWetProbeOn: Value<number>; uWetProbePos: Value<THREE.Vector3>; uWetProbeIntensity: Value<number>; radiusM: number };
  lamps: { uWetLampPos: Value<THREE.Vector4[]>; uWetLampColor: Value<THREE.Vector3[]>; uWetLampDir: Value<THREE.Vector4[]>; uWetLampCount: Value<number> };
  /** The headlight beams whose pools the wet road shines with (wet-road-lamps.ts pickWetRoadBeams) */
  beams: { uWetBeamPos: Value<THREE.Vector4[]>; uWetBeamDir: Value<THREE.Vector4[]>; uWetBeamCount: Value<number> };
  state: {
    uStateOn: Value<number>;
    uStateIndex: Value<THREE.Texture>;
    uStateAtlas: Value<THREE.Texture>;
    uStateGrid: Value<THREE.Vector4>;
    uStateGridSize: Value<THREE.Vector2>;
    uStateAtlasInfo: Value<THREE.Vector3>;
    uStateRubber: Value<number>;
    uStateDrying: Value<number>;
  };
  look: {
    dryRoughness: number;
    rubberRoughness: number;
    rubberAlbedo: number;
    wetAlbedo: number;
    dryingLine: { lighten: number; dull: number; gap: readonly [number, number] };
    dampRoughness: number;
    filmRoughness: number;
    puddleRoughness: number;
    streakStretch: number;
    lampSlots: number;
    beamSlots: number;
    beamSheen: {
      filmRoughness: number;
      puddleRoughness: number;
      rainRoughness: number;
      stretch: number;
      share: number;
      coneCos: number;
      coneInnerCos: number;
      cover: readonly [number, number, number, number, number];
      nearM: readonly [number, number];
      gain: number;
      color: readonly [number, number, number];
    };
    skidAlbedo: number;
    skidRoughness: number;
    skidSpecular: number;
    dirtColor: readonly [number, number, number];
    marbleAlbedo: number;
  };
}

interface AsphaltState {
  rubber: F;
  wetRaw: F;
  wet: F;
  film: F;
  puddle: F;
  mirror: F;
  rough: F;
  /** The state map's skid mark here (0 with the map off) */
  skid: F;
  /** The aggregate's slopes along world X and Z, and the raindrop rings' world slope (0 where none) */
  aggGrad: V2;
  ripple: V2;
}

const state = perBuild<AsphaltState>();

/** A black 1x1 cube with all six faces: what the probe's node binds until the probe has filmed a turn */
let blankCube: THREE.CubeTexture | null = null;
function blankProbe(): THREE.CubeTexture {
  if (!blankCube) {
    const face = () => {
      const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
      t.needsUpdate = true;
      return t;
    };
    blankCube = new THREE.CubeTexture([face(), face(), face(), face(), face(), face()]);
    blankCube.needsUpdate = true;
  }
  return blankCube;
}

/**
 * The probe's map as the GLSL samples it (textureLod at roughness's mip): a cube node whose texture follows the
 * probe's (a blank cube until there is one), and the mip count with it
 */
function probeSampler(p: AsphaltNodeArgs["probe"]): { cube: THREE.Node; maxLod: F } {
  const blank = blankProbe();
  const current = () => (p.uWetProbe.value as (THREE.Texture & { mipmaps?: unknown[] }) | null) ?? null;
  const cube = (cubeTexture(blank) as unknown as THREE.Node & { onRenderUpdate(fn: () => unknown): THREE.Node }).onRenderUpdate(
    () => current() ?? blank
  );
  const maxLod = (uniform(0) as unknown as { onRenderUpdate(fn: () => number): F }).onRenderUpdate(() =>
    Math.max(0, (current()?.mipmaps?.length ?? 1) - 1)
  );
  return { cube, maxLod };
}

registerNodePatch("asphalt-sheen", (material, ...args) => {
  const a = args[0] as AsphaltNodeArgs;
  const { look } = a;
  const probe = probeSampler(a.probe);
  const m = material as THREE.Material & Record<string, unknown>;
  // applyAsphaltSheen replaces the material's shader hook: so does this
  clearSteps(material);
  m.lcRubberMask = a.mask.texture;
  m.lcMaskMin = a.mask.worldMin;
  m.lcMaskSize = a.mask.worldSize;
  const f = (v: Value<number>) => reference("value", "float", v) as unknown as F;

  hookStep(material, "setupDiffuseColor", {
    after: (self, _result, builder) => {
      const P = positionWorld;
      const maskMin = materialReference("lcMaskMin", "vec2") as unknown as V2;
      const maskSize = materialReference("lcMaskSize", "vec2") as unknown as V2;
      const mask = ownTexture(m, "lcRubberMask", P.xz.sub(maskMin).div(maskSize)).toVar();
      const rubber = mask.r.toVar();
      const detail = f(a.quality.uAsphaltDetail);
      const puddleQ = f(a.quality.uPuddleQuality);
      // Where the cars have been (the track's state map): laid rubber, skid marks, dirt, marbles or the drier paths
      const stateOn = f(a.state.uStateOn).greaterThan(0.5);
      const drying = f(a.state.uStateDrying).greaterThan(0.5);
      const sFoot2 = fwidth(P.xz);
      const sFoot = max(sFoot2.x, sFoot2.y).toVar();
      const st = trackState(a.state, P.xz);
      const lineW = rubber.toVar();
      const skid = float(0.0).toVar();
      const dirt = float(0.0).toVar();
      const marble = float(0.0).toVar();
      If(stateOn, () => {
        rubber.assign(max(rubber.mul(f(a.state.uStateRubber)), st.r));
        lineW.assign(drying.select(max(st.a, mask.r.mul(0.8)), rubber));
        const grid = reference("value", "vec4", a.state.uStateGrid) as unknown as THREE.Node<"vec4">;
        const far = smoothstep(1.5, 6.0, sFoot.div(grid.w));
        skid.assign(st.g.mul(mix(1.0, 0.6, far)));
        dirt.assign(st.b);
        If(drying.not().and(st.a.greaterThan(0.004)), () => {
          const amount = min(1.0, st.a.mul(1.6));
          const dots = step(float(1.0).sub(amount.mul(0.7)), hash(floor(P.xz.div(0.045))));
          marble.assign(mix(dots, amount.mul(0.7), smoothstep(0.02, 0.07, sFoot)));
        });
      });
      // Roughness from the material's own (at least the dry floor), smoother on the rubbered line
      const baseRough = materialReference("roughness", "float") as unknown as F;
      let rough0 = mix(max(baseRough, look.dryRoughness), look.rubberRoughness, rubber) as unknown as F;
      if ((self as unknown as THREE.MeshStandardMaterial).roughnessMap) {
        const map = materialReference("roughnessMap", "texture") as unknown as THREE.Node<"vec4">;
        rough0 = rough0.mul(mix(1.0, map.g, 0.35));
      }
      const rough = rough0.toVar();
      const col = diffuseColor.rgb.mul(mix(1.0, look.rubberAlbedo, rubber)).toVar();
      // The aggregate (surface-detail.ts): its roughness here, its normal below; on Ultra shifted by parallax, with
      // the hollows darker. Never smoother than the rubbered line. Derivatives outside any branch
      const sdLook = a.surface.look;
      const sdUv = P.xz.div(sdLook.tileM).toVar();
      const sdDx = dFdx(sdUv).toVar();
      const sdDy = dFdy(sdUv).toVar();
      const sdDist = length(positionView).toVar();
      const sdFade = f(a.surface.quality)
        .greaterThan(0.5)
        .select(float(1.0).sub(smoothstep(sdLook.fadeNearM, sdLook.fadeFarM, sdDist)).mul(sdAa(sdDx, sdDy, a.surface.aaTiles)), float(0.0))
        .toVar();
      // Road detail blur (surface-detail.ts surfaceMotion): the grain blurred along the camera's travel
      sdStreak(sdDx, sdDy, sdFade, a.surface.motion, sdLook.tileM, a.surface.motionFadeTiles);
      const sd = vec3(0.0).toVar();
      If(sdFade.greaterThan(0.0), () => {
        const cell = sdCell(sdUv).toVar();
        const at = sdUv.toVar();
        const depth = sdParallaxDepth(a.surface, sdDist).toVar();
        If(depth.greaterThan(0.0), () => {
          const hit = sdParallax(a.surface.maps.h, sdUv, sdDx, sdDy, cell, depth).toVar();
          at.assign(hit.xy);
          const k = depth.div(sdLook.depthM / sdLook.tileM);
          col.mulAssign(mix(1.0, mix(CAVITY_ALBEDO, 1.0 + (1.0 - CAVITY_ALBEDO) * 0.5, hit.z).div(1.0 - (1.0 - CAVITY_ALBEDO) * 0.25), k));
        });
        sd.assign(sdSample(a.surface.maps.nr, at, sdDx, sdDy, cell).mul(sdFade));
        const swing = float(1.0).sub(rubber.mul(0.7)).mul(2.0 * sdLook.rough);
        rough.assign(rough.mul(sd.z.mul(swing).add(1.0)).clamp(look.rubberRoughness, 1.0));
        // The aggregate's grain in the colour (rough hollows darker), fainter where rubber fills it
        col.mulAssign(float(1.0).sub(sd.z.clamp(-0.5, 0.5).mul(float(1.0).sub(rubber.mul(0.6))).mul(2.0 * sdLook.albedo)));
      });
      If(stateOn, () => {
        col.mulAssign(mix(1.0, look.skidAlbedo, skid).mul(mix(1.0, look.marbleAlbedo, marble)));
        rough.assign(mix(rough, look.skidRoughness, skid));
        col.assign(mix(col, vec3(...look.dirtColor), dirt.mul(0.85)));
        rough.assign(mix(rough, 0.95, max(dirt, marble.mul(0.6))));
      });
      // Rain, in three stages of water: in the pores (darker, still rough), a film over the stones (smoother), and
      // standing water where the level tops the road's hollows (a near mirror). The line has its own water.
      const wetRaw = mix(f(a.wet.uWetness), f(a.wet.uLineWetness), lineW).toVar();
      const wet = float(0.0).toVar();
      const film = float(0.0).toVar();
      const puddle = float(0.0).toVar();
      const mirror = float(0.0).toVar();
      If(wetRaw.greaterThan(0.0), () => {
        const broad = valueNoise(P.xz.div(9.0)).toVar();
        const fine = detail.greaterThan(0.5).select(valueNoise(P.xz.div(2.3)), float(0.0)).toVar();
        // A damp road dries unevenly; a soaked one is evenly wet
        wet.assign(clamp(wetRaw.mul(broad.mul(0.22).add(fine.mul(0.08)).mul(float(1.0).sub(wetRaw)).add(1.0)), 0.0, 1.0));
        const level = mix(f(a.water.uWaterLevel), f(a.water.uLineWaterLevel), lineW).toVar();
        film.assign(smoothstep(0.0, 0.55, level));
        const relief = mask.g.add(broad.mul(0.16)).add(fine.mul(0.07));
        // asphalt-sheen.ts puddleShore: the first water in the deepest hollows, spreading out from them
        const shore = max(float(1.05).sub(level.mul(0.45)), float(1.25).sub(level.mul(5.45)));
        puddle.assign(level.greaterThan(0.0).and(puddleQ.greaterThan(0.5)).select(smoothstep(shore, shore.add(0.035), relief), float(0.0)));
        // the cars' drier line, as far as the sim's water on the line falls short of the road's beside it (asphalt-sheen.ts)
        const dl = look.dryingLine;
        const swept = lineW.mul(smoothstep(dl.gap[0], dl.gap[1], f(a.wet.uWetness).sub(f(a.wet.uLineWetness)))).toVar();
        const soak = smoothstep(0.0, 0.6, wet).mul(float(1.0).sub(swept.mul(dl.lighten))).toVar();
        // Water in the pores: much darker, and a little more saturated
        col.assign(max(mix(vec3(luminance(col)), col, soak.mul(0.3).add(1.0)), 0.0));
        col.mulAssign(mix(1.0, look.wetAlbedo, soak).mul(mix(1.0, 0.8, puddle)));
        // Rough when damp, smoother under a film, a mirror where water stands; rain too small to draw roughens it
        const rain = f(a.wet.uRainIntensity);
        const wetRough = mix(rough, look.dampRoughness, soak).toVar();
        wetRough.assign(mix(wetRough, rain.mul(0.05).add(look.filmRoughness), film.mul(soak)));
        rough.assign(mix(wetRough, rain.mul(0.035).add(look.puddleRoughness), puddle));
        mirror.assign(smoothstep(0.05, 0.6, wet).mul(float(1.0).sub(swept.mul(dl.dull))));
      });
      diffuseColor.assign(vec4(col, diffuseColor.a));
      // The normal's inputs, worked out here: the normal itself is built when first read, inside its own build, where
      // it can hold no vars or branches. World metres per pixel first (derivatives outside any branch)
      const foot2 = fwidth(P.xz);
      const foot = max(foot2.x, foot2.y).toVar();
      // The aggregate's slopes on the road. Water levels the grain: a faint trace under a film, none under standing water
      const aggGrad = sd.xy
        .mul(sdLook.normal)
        .mul(mix(1.0, 0.04, puddle))
        .mul(mix(1.0, 0.15, film.mul(wet)))
        .toVar();
      // Raindrop rings: on standing water above all, faintly on the film
      const rain = f(a.wet.uRainIntensity);
      const rippleW = rain.mul(puddle.add(puddleQ.greaterThan(1.5).select(film.mul(wet).mul(0.4).mul(float(1.0).sub(puddle)), float(0.0))));
      const rippleFade = float(1.0).sub(smoothstep(0.012, 0.03, foot));
      const ripple = vec2(0.0).toVar();
      If(detail.greaterThan(0.5).and(rippleW.mul(rippleFade).greaterThan(0.01)), () => {
        ripple.assign(ripples(P.xz, f(a.wet.uWetTime), rain, puddleQ).mul(rippleW.mul(rippleFade)));
      });
      // Wakes: the trails the wheels leave through the puddles (and the film of a soaked road): along each tyre's track
      // the water churned (its mirror broken, rougher), and a crest running out to each side, the two opening into a V
      // behind the car as the trail ages
      const wakeW = puddle.add(film.mul(wet).mul(0.6)).clamp(0.0, 1.0).mul(float(1.0).sub(smoothstep(0.03, 0.08, foot))).toVar();
      If(f(a.wakes.uWakeOn).greaterThan(0.5).and(wakeW.greaterThan(0.01)), () => {
        // The arrays themselves (their vectors are set in place), as the other per-frame arrays on WebGPU are read
        const wakeArr = uniformArray(a.wakes.uWakes.value, "vec4") as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const dirArr = uniformArray(a.wakes.uWakeDirs.value, "vec4") as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const now = f(a.wakes.uWakeTime);
        const slope = vec2(0.0).toVar();
        const churn = float(0.0).toVar();
        Loop(a.wakes.slots, ({ i }: { i: THREE.Node<"int"> }) => {
          const w = wakeArr.element(i);
          const age0 = now.sub(w.z).toVar();
          If(age0.greaterThan(0.0).and(age0.lessThan(a.wakes.lifeS)), () => {
            const dir = dirArr.element(i);
            // The nearest point on the segment back from its newest end, and how much older the trail is there
            const back = clamp(dot(w.xy.sub(P.xz), dir.xy), 0.0, dir.z).toVar();
            const age = age0.add(back.div(max(dir.w, 5.0))).toVar();
            const d = P.xz.sub(w.xy.sub(dir.xy.mul(back))).toVar();
            const r = length(d).toVar();
            If(age.lessThan(a.wakes.lifeS).and(r.lessThan(age.mul(1.3).add(0.9))), () => {
              const fade = float(1.0).sub(age.div(a.wakes.lifeS)).toVar();
              const k = fade.mul(w.w).toVar();
              // The tyre's track, a little wider than the tread and spreading as the water settles back
              const half = age.mul(0.3).add(0.2);
              churn.assign(max(churn, float(1.0).sub(smoothstep(half.mul(0.45), half, r)).mul(k)));
              // The crest running out from the track at about 1.1 m/s, widening as it goes
              const width = age.mul(0.1).add(0.07);
              const x = r.sub(age.mul(1.1).add(0.22)).div(width).toVar();
              If(x.abs().lessThan(2.6), () => {
                const e = x.mul(x).negate().exp();
                const pix = x.mul(Math.PI);
                const dhdr = pix.cos().mul(Math.PI).sub(x.mul(2.0).mul(pix.sin())).mul(e).mul(k.mul(k)).mul(0.07).div(width.mul(4.0));
                slope.addAssign(d.div(max(r, 1e-3)).mul(dhdr));
              });
            });
          });
        });
        // The churned water: choppy (a fine wobble on the normal), rough, and no longer a mirror
        const c = churn.mul(wakeW).toVar();
        const chop = vec2(valueNoise(P.xz.mul(5.0).add(now.mul(3.0))), valueNoise(P.xz.mul(5.0).add(vec2(17.0, now.mul(-3.0))))).sub(0.5);
        ripple.addAssign(slope.mul(wakeW).add(chop.mul(c).mul(0.5)));
        rough.assign(mix(rough, 0.42, c.mul(0.85)));
        mirror.mulAssign(float(1.0).sub(c.mul(0.8)));
        // Fresh, it is white with air: foam along the track, settling over the trail's life. On a dark, rain-dulled road
        // this is what shows (a broken mirror there changes little)
        diffuseColor.assign(vec4(mix(diffuseColor.rgb, vec3(0.5, 0.52, 0.54), c.mul(0.45)), diffuseColor.a));
      });
      state.set(self, { rubber, wetRaw, wet, film, puddle, mirror, rough, skid, aggGrad, ripple } as unknown as AsphaltState);
      // Ultra's wet reflections: where the road mirrors, and how much (none dry, none on skid marks), at the roughness
      // the lights use (after the specular anti-aliasing, specular-aa.ts: rippled water traces no sharp reflection)
      // (and, dry, only with `?sheen=<share>`: SHEEN)
      self.mrtNode = wetMrtFor(builder, mirror.mul(float(1.0).sub(skid.mul(1.0 - look.skidSpecular))), roughness as unknown as F, float(1.0) as unknown as F);
    },
  });

  hookStep(material, "setupVariants", {
    before: (self) => {
      const s = state.get(self);
      if (s) self.roughnessNode = s.rough;
    },
  });

  hookStep(material, "setupNormal", {
    after: (self, normalIn) => {
      const s = state.get(self);
      if (!s) return normalIn;
      // Water fills the texture: the normal map's detail drowns under a film and goes under standing water
      const drowned = normalize(mix(normalIn as V3, normalViewGeometry, clamp(s.puddle.mul(0.9).add(s.film.mul(s.wet).mul(0.45)), 0.0, 1.0)));
      const n1 = s.wetRaw.greaterThan(0.0).select(drowned, normalIn as V3) as unknown as V3;
      const n2 = normalize(n1.add(cameraViewMatrix.mul(vec4(s.aggGrad.x, 0.0, s.aggGrad.y, 0.0)).xyz));
      const rippled = normalize(n2.sub(cameraViewMatrix.mul(vec4(s.ripple.x, 0.0, s.ripple.y, 0.0)).xyz));
      return dot(s.ripple, s.ripple).greaterThan(0.0).select(rippled, n2);
    },
  });

  // Lamps in the wet road: a glossy highlight per lamp, stretched along the view, with water's Fresnel
  hookStep(material, "setupLightingModel", {
    after: (self, model) => {
      const lm = model as LightingModelLike | null;
      if (!lm) return model;
      wrapModel(lm, "indirect", (base, builder) => {
        const s = state.get(self);
        if (s) {
          // The wet road reflects the world round the car (the probe's view) instead of the sky alone. A sphere round
          // the probe stands in for the stands and walls, so what this point reflects is looked up where its ray would
          // meet them; past it, the probe's view of the distance and the sky is everyone's (asphalt-sheen.ts)
          const ctx = builder.context as unknown as { radiance: V3 };
          If(s.mirror.greaterThan(0.0).and(f(a.probe.uWetProbeOn).greaterThan(0.5)), () => {
            const V = normalize(cameraPosition.sub(positionWorld));
            const N = normalWorld.toVar();
            const R0 = V.negate().reflect(N);
            const R = vec3(R0.x, max(R0.y, 0.0), R0.z).toVar();
            const P = positionWorld.sub(reference("value", "vec3", a.probe.uWetProbePos)).toVar();
            const B = dot(P, R);
            const C = dot(P, P).sub(a.probe.radiusM * a.probe.radiusM);
            const dir0 = C.lessThan(0.0).select(P.add(R.mul(sqrt(max(B.mul(B).sub(C), 0.0)).sub(B))), R);
            const rgh = roughness as unknown as F;
            const r4 = rgh.mul(rgh).mul(rgh).mul(rgh);
            const dir = mix(normalize(dir0), N, r4);
            const level = probe.maxLod.mul(clamp(rgh, 0.0, 1.0)).mul(float(2.0).sub(clamp(rgh, 0.0, 1.0)));
            const seen = (probe.cube as unknown as { sample(d: V3): { level(l: F): THREE.Node<"vec4"> & { rgb: V3 } } }).sample(dir).level(level).rgb;
            ctx.radiance.assign(mix(ctx.radiance, seen.mul(f(a.probe.uWetProbeIntensity)), s.mirror));
          });
        }
        base(builder);
        if (!s) return;
        // Rubber on the road takes the sky's reflection away too: from grazing views a mark is mostly a duller road
        const refl = (builder.context as unknown as { reflectedLight: ReflectedLight }).reflectedLight;
        (refl.indirectSpecular as V3).mulAssign(mix(1.0, look.skidSpecular, s.skid));
        const count = f(a.lamps.uWetLampCount);
        const posArr = reference("value", "vec4", a.lamps.uWetLampPos) as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const colArr = reference("value", "vec3", a.lamps.uWetLampColor) as unknown as { element(i: unknown): V3 };
        const dirArr = reference("value", "vec4", a.lamps.uWetLampDir) as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const reflected = (builder.context as unknown as { reflectedLight: ReflectedLight }).reflectedLight;
        If(s.mirror.greaterThan(0.0).and(count.greaterThan(0.5)), () => {
          const P = positionWorld;
          const LV = normalize(cameraPosition.sub(P)).toVar();
          const LN = normalWorld.toVar();
          const NV = max(dot(LN, LV), 0.08).toVar();
          const T0 = LV.sub(LN.mul(dot(LV, LN))).toVar();
          const T = dot(T0, T0).greaterThan(1e-8).select(normalize(T0), vec3(1.0, 0.0, 0.0)).toVar();
          const Bt = cross(LN, T).toVar();
          const A = max(roughness.mul(roughness), 0.002).toVar();
          const glint = vec3(0.0).toVar();
          Loop(look.lampSlots, ({ i }: { i: THREE.Node<"int"> }) => {
            If(float(i).lessThan(count), () => {
              const lampPos = posArr.element(i);
              const L0 = lampPos.xyz.sub(P);
              const D2 = max(dot(L0, L0), 0.04).toVar();
              const D = sqrt(D2);
              const L = L0.div(D).toVar();
              const beam = dirArr.element(i);
              const cone = beam.w
                .lessThan(-1.5)
                .select(float(1.0), smoothstep(beam.w, mix(beam.w, 1.0, 0.5), dot(L.negate(), beam.xyz)))
                .mul(dot(LN, L).greaterThan(0.0).select(1.0, 0.0));
              const Ax = min(1.0, A.add(lampPos.w.mul(0.5).div(D))).toVar();
              const Ay = min(1.0, Ax.mul(look.streakStretch));
              const H = normalize(L.add(LV)).toVar();
              const Ht = dot(H, T).div(Ay);
              const Hb = dot(H, Bt).div(Ax);
              const Hn = dot(H, LN);
              const den = Ht.mul(Ht).add(Hb.mul(Hb)).add(Hn.mul(Hn));
              const Dg = float(1.0).div(Ax.mul(Ay).mul(den).mul(den).mul(Math.PI));
              const Fr = pow(float(1.0).sub(clamp(dot(LV, H), 0.0, 1.0)), 5.0).mul(0.98).add(0.02);
              glint.addAssign(colArr.element(i).mul(cone.mul(Dg).mul(Fr).div(NV.mul(4.0).mul(D2))));
            });
          });
          (reflected.directSpecular as V3).addAssign(glint.mul(s.mirror));
        });
        // The beams' pools on the wet road: the broad, rough share of the water's microfacets sends some of a
        // headlight's light back toward a camera behind the lamp (asphalt-sheen.ts, the same maths)
        const sheenK = look.beamSheen;
        const beamCount = f(a.beams.uWetBeamCount);
        const bPosArr = reference("value", "vec4", a.beams.uWetBeamPos) as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const bDirArr = reference("value", "vec4", a.beams.uWetBeamDir) as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        If(s.mirror.greaterThan(0.0).and(beamCount.greaterThan(0.5)), () => {
          const P = positionWorld;
          const BV = normalize(cameraPosition.sub(P)).toVar();
          const BN = normalWorld.toVar();
          const BNV = max(dot(BN, BV), 0.02).toVar();
          const T0 = BV.sub(BN.mul(dot(BV, BN))).toVar();
          const T = dot(T0, T0).greaterThan(1e-8).select(normalize(T0), vec3(1.0, 0.0, 0.0)).toVar();
          const Bt = cross(BN, T).toVar();
          const R = mix(sheenK.filmRoughness, sheenK.puddleRoughness, s.puddle).add(f(a.wet.uRainIntensity).mul(sheenK.rainRoughness));
          const Ax = R.mul(R).toVar();
          const Ay = min(1.0, Ax.mul(sheenK.stretch)).toVar();
          const Ga2 = Ax.mul(Ay).toVar();
          const G1V = BNV.mul(2.0).div(BNV.add(sqrt(Ga2.add(float(1.0).sub(Ga2).mul(BNV).mul(BNV))))).toVar();
          const Fr = pow(float(1.0).sub(BNV), 5.0).mul(0.98).add(0.02).toVar();
          const cv = sheenK.cover;
          const cover = clamp(
            float(cv[0]).add(valueNoise(P.xz.div(cv[2]) as unknown as V2).mul(cv[1])).add(valueNoise(P.xz.div(cv[4]).add(7.3) as unknown as V2).mul(cv[3])),
            0.1,
            1.4
          ).toVar();
          const sheen = float(0.0).toVar();
          Loop(look.beamSlots, ({ i }: { i: THREE.Node<"int"> }) => {
            If(float(i).lessThan(beamCount), () => {
              const bp = bPosArr.element(i);
              const bd = bDirArr.element(i);
              const L0 = bp.xyz.sub(P);
              const dist = length(L0).toVar();
              const r = dist.div(bd.w).toVar();
              const L = L0.div(max(dist, 1e-3)).toVar();
              const z = dot(L, bd.xyz).negate().toVar();
              const NL = dot(BN, L).toVar();
              If(r.lessThan(1.0).and(bp.w.greaterThan(0.0)).and(z.greaterThan(sheenK.coneCos)).and(NL.greaterThan(0.0)), () => {
                // the point's angles off the beam's axis, right and up (the world's up: tangents in degrees)
                const fwd = bd.xyz;
                const right = vec3(fwd.z.negate(), 0.0, fwd.x).mul(inverseSqrt(max(fwd.x.mul(fwd.x).add(fwd.z.mul(fwd.z)), 1e-6)));
                const up = cross(right, fwd);
                const shape = lowBeamLite(dot(L, right).negate().div(z).mul(57.29578) as unknown as F, dot(L, up).negate().div(z).mul(57.29578) as unknown as F);
                const win = float(1.0).sub(r.mul(r).mul(r).mul(r));
                // the cone's edge, soft (near the car it runs across the road)
                const coneSoft = smoothstep(sheenK.coneCos, sheenK.coneInnerCos, z);
                const E = bp.w
                  .mul(sheenK.gain)
                  .mul(shape)
                  .mul(coneSoft)
                  .mul(win)
                  .mul(win)
                  .div(pow(max(dist, 0.1), 0.8))
                  .mul(smoothstep(sheenK.nearM[0], sheenK.nearM[1], dist));
                const H = normalize(L.add(BV)).toVar();
                const Ht = dot(H, T).div(Ay);
                const Hb = dot(H, Bt).div(Ax);
                const Hn = dot(H, BN);
                const den = Ht.mul(Ht).add(Hb.mul(Hb)).add(Hn.mul(Hn));
                const Dg = float(1.0).div(Ax.mul(Ay).mul(den).mul(den).mul(Math.PI));
                const G1L = NL.mul(2.0).div(NL.add(sqrt(Ga2.add(float(1.0).sub(Ga2).mul(NL).mul(NL)))));
                sheen.addAssign(E.mul(Dg).mul(Fr).mul(G1L).mul(G1V).div(BNV.mul(4.0)));
              });
            });
          });
          (reflected.directSpecular as V3).addAssign(vec3(...sheenK.color).mul(sheen.mul(cover).mul(s.mirror).mul(sheenK.share)));
        });
      });
      return lm;
    },
  });
});
