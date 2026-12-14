import * as THREE from "three/webgpu";
import {
  If,
  attribute,
  cameraPosition,
  clamp,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  float,
  int,
  length,
  log2,
  luminance,
  materialAO,
  materialEmissive,
  materialOpacity,
  materialReference,
  materialRoughness,
  max,
  min,
  mix,
  normalViewGeometry,
  normalWorld,
  positionLocal,
  positionWorld,
  reference,
  smoothstep,
  specularColor,
  specularColorBlended,
  specularF90,
  step,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
  vertexColor,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { clearSteps, hookStep, isSunLight, perBuild, previousFromPlaced, wrapModel, type LightingModelLike } from "./material-hooks";
import { sdColour, sdStreak } from "./surface-detail";
import type { F, V2, V3 } from "./world-noise";

/*
 * The WebGPU twins of the world materials' GLSL patches (ground-detail.ts, leaf-shading.ts, trackside-wet.ts,
 * drifting-objects.ts, vertex-occlusion.ts, venue-night-lighting.ts). Each registers under the name its GLSL site
 * passes to applyNodePatch, takes the same shared `{ value }` objects and constants, and keeps one material's own values
 * in properties of that material (read per draw), so materials with the same patches share one build.
 */

type Mat = THREE.Material & Record<string, unknown>;
type Value<T> = { value: T };

/** A texture of this material's own, sampled at `uvNode`: the node is shared, the texture is read per draw */
export function ownTexture(material: Mat, property: string, uvNode: V2) {
  return texture(material[property] as THREE.Texture, uvNode).onObjectUpdate(({ material: m }) => (m as Mat)[property] as THREE.Texture);
}

/** GLSL `material.specularColor *= k` and the rest of the specular, after the class's setupSpecular */
function scaleSpecular(material: THREE.Material, k: number): void {
  hookStep(material, "setupSpecular", {
    after: () => {
      specularColor.assign(specularColor.mul(k));
      specularColorBlended.assign(specularColorBlended.mul(k));
      specularF90.mulAssign(k);
    },
  });
}

/** diffuseColor.rgb = f( diffuseColor.rgb ), after the class's setupDiffuseColor (map, vertex colours, alpha test) */
function setDiffuseRgb(rgb: V3): void {
  diffuseColor.assign(vec4(rgb, diffuseColor.a));
}

// --- ground-detail.ts ------------------------------------------------------------------------------------------

interface GroundDetailArgs {
  map: THREE.Texture;
  tileM: number;
  mean: THREE.Vector3;
  strength: number;
  fadeNearM: number;
  fadeFarM: number;
  specular: number;
  /** surface-detail.ts surfaceQuality: 0 (Low) keeps the plain single tap */
  quality: Value<number>;
  /** Road detail blur: the camera's travel over the frame (surface-detail.ts surfaceMotion) and its fade */
  motion?: Value<THREE.Vector2>;
  motionFadeTiles?: readonly [number, number];
}

registerNodePatch("ground-detail", (material, ...args) => {
  const a = args[0] as GroundDetailArgs;
  const m = material as Mat;
  clearSteps(material);
  m.lcGroundDetailMap = a.map;
  m.lcGroundDetailTile = a.tileM;
  m.lcGroundDetailMean = a.mean;
  hookStep(material, "setupDiffuseColor", {
    after: () => {
      const p = positionWorld;
      const tile = materialReference("lcGroundDetailTile", "float") as unknown as F;
      const mean = materialReference("lcGroundDetailMean", "vec3") as unknown as V3;
      const fade = float(1.0).sub(smoothstep(a.fadeNearM, a.fadeFarM, length(p.sub(cameraPosition)))).toVar();
      // The close repeat stochastically tiled (derivatives outside any branch)
      const gdUv = p.xz.div(tile).toVar();
      const read = (uv: V2, dx: V2, dy: V2) =>
        texture(m.lcGroundDetailMap as THREE.Texture, uv)
          .grad(dx, dy)
          .onObjectUpdate(({ material: mm }) => (mm as Mat).lcGroundDetailMap as THREE.Texture).rgb as unknown as V3;
      const gdDx = dFdx(gdUv).toVar();
      const gdDy = dFdy(gdUv).toVar();
      // Road detail blur (surface-detail.ts surfaceMotion): the close repeat blurred along the camera's travel
      sdStreak(gdDx, gdDy, fade, a.motion, tile, a.motionFadeTiles);
      const near = vec3(0.0).toVar();
      If((reference("value", "float", a.quality) as unknown as F).greaterThan(0.5), () => {
        near.assign(sdColour(read, gdUv, gdDx, gdDy, mean));
      }).Else(() => {
        // Low: the plain repeat, one tap
        near.assign(read(gdUv, gdDx, gdDy));
      });
      const far = ownTexture(m, "lcGroundDetailMap", p.xz.div(tile.mul(5.37)).add(0.31)).rgb;
      const gd = clamp(near.mul(0.65).add(far.mul(0.35)).div(mean), 0.0, 2.5);
      setDiffuseRgb(diffuseColor.rgb.mul(mix(vec3(1.0), gd, fade.mul(a.strength))));
    },
  });
  scaleSpecular(material, a.specular);
});

// --- leaf-shading.ts -------------------------------------------------------------------------------------------

interface LeafArgs {
  specular: number;
  alphaPerMip: number;
}

const mapSize = (m: THREE.Material): THREE.Vector2 => {
  const own = m as Mat;
  const size = (own.lcLeafMapSize as THREE.Vector2 | undefined) ?? (own.lcLeafMapSize = new THREE.Vector2(1, 1));
  const image = (m as THREE.MeshStandardMaterial).map?.image as { width?: number; height?: number } | undefined;
  if (image?.width && image.height) size.set(image.width, image.height);
  return size;
};

registerNodePatch("leaf-shading", (material, ...args) => {
  const a = args[0] as LeafArgs;
  clearSteps(material);
  mapSize(material);
  hookStep(material, "setupDiffuseColor", {
    before: (self) => {
      // The alpha scaled up by the mip level the map is sampled at, so the crowns keep their cover at a distance
      const size = uniform(new THREE.Vector2(1, 1)).onObjectUpdate(({ material: m }) => mapSize(m as THREE.Material));
      const texel = uv().mul(size);
      const dx = dFdx(texel);
      const dy = dFdy(texel);
      const mip = max(0.0, log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-8)).mul(0.5));
      const opacity = (self.opacityNode as F | null) ?? (materialOpacity as unknown as F);
      self.opacityNode = opacity.mul(mip.mul(a.alphaPerMip).add(1.0));
    },
  });
  // A card seen from behind keeps its own normal (not flipped to face the camera)
  hookStep(material, "setupNormal", { after: (self, normal) => ((self as unknown as THREE.MeshStandardMaterial).normalMap ? normal : normalViewGeometry) });
  scaleSpecular(material, a.specular);
});

// --- trackside-wet.ts ------------------------------------------------------------------------------------------

interface TracksideWetArgs {
  wetness: Value<number>;
  kind: THREE.Vector3;
  /** TRACKSIDE_WET_PARAMS.soft: vegetation's albedo and roughness */
  vegetation: { albedo: number; roughness: number };
}

const tracksideWet = perBuild<{ wet: F; veg: F }>();

registerNodePatch("trackside-wet", (material, ...args) => {
  const a = args[0] as TracksideWetArgs;
  (material as Mat).lcTrackWetKind = a.kind;
  hookStep(material, "setupDiffuseColor", {
    after: (self) => {
      const trackWet = reference("value", "float", a.wetness) as unknown as F;
      const kind = materialReference("lcTrackWetKind", "vec3") as unknown as V3;
      // How much rain this face catches: level ground all of it, a wall about a third, an overhang none
      const ny = normalWorld.y;
      const wet = trackWet.mul(smoothstep(-0.1, 0.8, ny).mul(0.65).add(0.35)).mul(smoothstep(-0.6, -0.2, ny)).toVar();
      const green = diffuseColor.g.sub(max(diffuseColor.r, diffuseColor.b));
      const veg = kind.z.greaterThan(1.5).select(float(1.0), kind.z.greaterThan(0.5).select(smoothstep(0.012, 0.05, green), float(0.0))).toVar();
      const albedo = mix(kind.x, a.vegetation.albedo, veg);
      const luma = luminance(diffuseColor.rgb);
      setDiffuseRgb(max(mix(vec3(luma), diffuseColor.rgb, wet.mul(0.25).add(1.0)), 0.0).mul(mix(1.0, albedo, wet)));
      tracksideWet.set(self, { wet: wet as unknown as F, veg: veg as unknown as F });
    },
  });
  hookStep(material, "setupVariants", {
    before: (self) => {
      const s = tracksideWet.get(self);
      if (!s) return;
      const kind = materialReference("lcTrackWetKind", "vec3") as unknown as V3;
      const rough = mix(kind.y, a.vegetation.roughness, s.veg);
      const r = (self.roughnessNode as F | null) ?? (materialRoughness as unknown as F);
      self.roughnessNode = mix(r, min(r, rough), s.wet);
    },
  });
});

// --- drifting-objects.ts ---------------------------------------------------------------------------------------

registerNodePatch("drifting-objects", (material, ...args) => {
  const [offsets, slots] = args as [THREE.Vector3[], number];
  const m = material as Mat;
  m.lcDriftOffsets = offsets;
  const slot = int(clamp(attribute("_drift", "float").mul(slots), 0.0, slots - 1));
  const offset = (materialReference("lcDriftOffsets", "vec3") as unknown as { element(i: unknown): V3 }).element(slot);
  const prev = (m.positionNode as V3 | null | undefined) ?? (positionLocal as unknown as V3);
  m.positionNode = prev.add(offset);
  previousFromPlaced(material as unknown as THREE.Material);
});

// --- vertex-occlusion.ts ---------------------------------------------------------------------------------------

registerNodePatch("vertex-occlusion", (material, ...args) => {
  const [attributeName, directShare] = args as [string, number];
  const occlusion = () => clamp(attribute(attributeName, "float"), 0.0, 1.0);
  // Ambient light: as an occlusion map (three takes the specular occlusion from it as the GLSL patch does)
  // (set before setupAmbientOcclusion, which follows setupDiffuseColor)
  hookStep(material, "setupDiffuseColor", {
    before: (self) => {
      const own = self.aoNode as F | null;
      const base = own ?? ((self as unknown as THREE.MeshStandardMaterial).aoMap ? (materialAO as unknown as F) : null);
      self.aoNode = base ? base.mul(occlusion()) : occlusion();
    },
  });
  // A share of the sun's (and every lamp's) light too
  hookStep(material, "setupLightingModel", {
    after: (_self, model) => {
      const lm = model as LightingModelLike | null;
      if (!lm) return model;
      const direct = mix(1.0, occlusion(), directShare);
      wrapModel(lm, "direct", (base, input, builder) => base({ ...input, lightColor: (input.lightColor as V3).mul(direct) as THREE.Node }, builder));
      return lm;
    },
  });
});

// --- venue-night-lighting.ts -----------------------------------------------------------------------------------

interface VenueArgs {
  map: Value<THREE.Texture | null>;
  box: Value<THREE.Vector4>;
  night: Value<number>;
  flood: Value<number>;
  accent: Value<number>;
  moonlightFloor: readonly [number, number, number];
  vertexColorEmissive: boolean;
}

registerNodePatch("venue-night", (material, ...args) => {
  const a = args[0] as VenueArgs;
  const texture0 = a.map.value;
  if (texture0) {
    const lookup = perBuild<{ venue: THREE.Node; inside: F }>();
    const read = (self: object) => {
      let s = lookup.get(self);
      if (!s) {
        const box = reference("value", "vec4", a.box) as unknown as THREE.Node<"vec4">;
        const venueUv = positionWorld.xz.sub(box.xy).mul(box.zw).toVar();
        const inside = step(0.0, venueUv.x).mul(step(venueUv.x, 1.0)).mul(step(0.0, venueUv.y)).mul(step(venueUv.y, 1.0));
        // Read only once night falls: Ultra sets the lighting up on every session, day ones included (the first dusk
        // or rain then builds nothing), and by day the map would change nothing (night 0: key light 1, no accent)
        const venue = vec4(0.0, 0.0, 0.0, 1.0).toVar();
        If((reference("value", "float", a.night) as unknown as F).greaterThan(0.0), () => {
          venue.assign(texture(texture0, venueUv));
        });
        s = { venue, inside: inside as unknown as F };
        lookup.set(self, s);
      }
      return s;
    };
    hookStep(material, "setupLightingModel", {
      after: (self, model) => {
        const lm = model as LightingModelLike | null;
        if (!lm) return model;
        const night = reference("value", "float", a.night) as unknown as F;
        const flood = reference("value", "float", a.flood) as unknown as F;
        const accent = reference("value", "float", a.accent) as unknown as F;
        const floor = vec3(...a.moonlightFloor);
        wrapModel(lm, "direct", (base, input, builder) => {
          if (!isSunLight(input.lightNode)) return base(input, builder);
          // The key light scaled by the map: along the road and under the masts, moonlight beyond
          const { venue, inside } = read(self);
          const key = mix(vec3(1.0), max(vec3((venue as unknown as THREE.Node<"vec4">).a.mul(inside)), floor), night.mul(flood));
          base({ ...input, lightColor: (input.lightColor as V3).mul(key) as THREE.Node }, builder);
        });
        wrapModel(lm, "indirectDiffuse", (base, builder) => {
          const { venue, inside } = read(self);
          const irradiance = (builder.context as unknown as { irradiance: V3 }).irradiance;
          irradiance.addAssign((venue as unknown as THREE.Node<"vec4">).rgb.mul(inside.mul(accent).mul(night)));
          base(builder);
        });
        return lm;
      },
    });
  }
  // (GLSL: only where the material draws vertex colours, USE_COLOR)
  if (a.vertexColorEmissive && (material as THREE.MeshStandardMaterial).vertexColors) {
    const m = material as Mat;
    const prev = (m.emissiveNode as V3 | null | undefined) ?? (materialEmissive as unknown as V3);
    m.emissiveNode = prev.mul(vertexColor().rgb);
  }
  // One venue map per session: a new circuit's materials must not take the last one's build
  return `${texture0 ? texture0.id : "nomap"}${a.vertexColorEmissive ? "-vc" : ""}`;
});
