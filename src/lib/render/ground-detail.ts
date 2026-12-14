import * as THREE from "three";
import { applyNodePatch } from "./node-patches";
import { patchShader } from "./shader-patch";
import { tieredAnisotropy } from "./texture-anisotropy";
import { applySurfaceDetail, SURFACE_DETAIL_GLSL, SURFACE_MOTION_FADE_TILES, surfaceMotion, surfaceQuality } from "./surface-detail";

/**
 * Close-range detail on the converted circuits' ground (scripts/tracks/port_ac_track.py). The mods paint their ground
 * as one photo or render over the whole site and tile a detail texture over it in their own shader; the GLB keeps
 * the big texture (at 2048, about a metre to a texel) and carries the main detail texture in the material's black
 * emissive slot, with `extras.groundDetail` = { tileM, mean }. Here the detail moves out of the emissive slot into a
 * world-space layer: sampled on the ground plane at two scales (one repeat every `tileM` metres, and a larger one that
 * breaks up the repeats), divided by its own mean colour so the ground keeps the photo's colour, and faded out with
 * distance, where the photo alone is sharp enough and the tiling would shimmer. The close repeat is stochastically
 * tiled (surface-detail.ts: two taps at a random offset and quarter-turn per cell, blended as deviations from the mean
 * colour), so it never shows a grid. The ground is matte: its specular is cut to a quarter. On top, the scanned grass
 * detail (normal and roughness) from surface-detail.ts.
 */

/** How strongly the detail modulates the ground close up (0 none, 1 full) */
const STRENGTH = 0.55;
/** Distance band (m) over which the detail fades out */
const FADE_NEAR_M = 30;
const FADE_FAR_M = 160;
/** The ground's specular against the stock material's */
const SPECULAR = 0.25;

interface GroundDetailExtras {
  tileM: number;
  mean: [number, number, number];
}

function isGroundDetail(value: unknown): value is GroundDetailExtras {
  const v = value as GroundDetailExtras | undefined;
  return !!v && typeof v.tileM === "number" && v.tileM > 0 && Array.isArray(v.mean) && v.mean.length === 3;
}

export function applyGroundDetail(mat: THREE.Material): void {
  const std = mat as THREE.MeshStandardMaterial;
  const extras = std.userData?.groundDetail;
  if (!std.isMeshStandardMaterial || !isGroundDetail(extras) || !std.emissiveMap || std.userData.groundDetailApplied) return;
  std.userData.groundDetailApplied = true;
  const detail = std.emissiveMap;
  std.emissiveMap = null;
  detail.wrapS = detail.wrapT = THREE.RepeatWrapping;
  tieredAnisotropy(detail, 8);
  const uniforms = {
    groundDetailMap: { value: detail },
    groundDetailTile: { value: extras.tileM },
    groundDetailMean: { value: new THREE.Vector3(...extras.mean.map((c) => Math.max(c, 0.02))) },
    groundDetailStrength: { value: STRENGTH },
    // Low keeps the plain single tap
    groundDetailQuality: surfaceQuality,
    // Road detail blur: the camera's travel over the frame (surface-detail.ts)
    uSdMotion: surfaceMotion,
  };
  std.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, [
      ["#include <common>", "#include <common>\nvarying vec3 vGroundWorld;"],
      ["#include <worldpos_vertex>", "#include <worldpos_vertex>\n\tvGroundWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;"],
    ], "ground detail vertex");
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      [
        "#include <common>",
        "#include <common>\nvarying vec3 vGroundWorld;\nuniform sampler2D groundDetailMap;\nuniform float groundDetailTile;\nuniform vec3 groundDetailMean;\nuniform float groundDetailStrength;\nuniform float groundDetailQuality;\n" + SURFACE_DETAIL_GLSL,
      ],
      [
        "#include <map_fragment>",
        /* glsl */ `#include <map_fragment>
	vec2 gdUv = vGroundWorld.xz / groundDetailTile;
	vec2 gdDx = dFdx( gdUv );
	vec2 gdDy = dFdy( gdUv );
	{
		float gdFade = 1.0 - smoothstep( ${FADE_NEAR_M.toFixed(1)}, ${FADE_FAR_M.toFixed(1)}, length( vGroundWorld - cameraPosition ) );
		if ( gdFade > 0.0 && ( uSdMotion.x != 0.0 || uSdMotion.y != 0.0 ) ) {
			// Road detail blur (surface-detail.ts surfaceMotion): the close repeat blurred along the camera's travel
			vec2 gdM = uSdMotion / groundDetailTile;
			lcSdStreak( gdDx, gdDy, gdM );
			gdFade *= LC_SD_MOTION_FADE( gdM );
		}
		if ( gdFade > 0.0 ) {
			vec3 gdNear;
			if ( groundDetailQuality > 0.5 ) {
				// The close repeat, stochastically tiled: two cells' taps as deviations from the mean colour
				vec2 gdCell = lcSdCell( gdUv );
				mat2 gdRa = lcSdTurn( gdCell.x );
				mat2 gdRb = lcSdTurn( gdCell.x + 1.0 );
				vec3 gdA = textureGrad( groundDetailMap, gdRa * gdUv + lcSdHash2( vec2( gdCell.x, 3.7 ) ) * 8.0, gdRa * gdDx, gdRa * gdDy ).rgb / groundDetailMean - 1.0;
				vec3 gdB = textureGrad( groundDetailMap, gdRb * gdUv + lcSdHash2( vec2( gdCell.x + 1.0, 3.7 ) ) * 8.0, gdRb * gdDx, gdRb * gdDy ).rgb / groundDetailMean - 1.0;
				float gdW = gdCell.y;
				gdNear = groundDetailMean * ( 1.0 + mix( gdA, gdB, gdW ) * inversesqrt( ( 1.0 - gdW ) * ( 1.0 - gdW ) + gdW * gdW ) );
			} else {
				// Low: the plain repeat, one tap
				gdNear = textureGrad( groundDetailMap, gdUv, gdDx, gdDy ).rgb;
			}
			vec3 gdFar = texture2D( groundDetailMap, vGroundWorld.xz / ( groundDetailTile * 5.37 ) + 0.31 ).rgb;
			vec3 gd = clamp( ( gdNear * 0.65 + gdFar * 0.35 ) / groundDetailMean, 0.0, 2.5 );
			diffuseColor.rgb *= mix( vec3( 1.0 ), gd, groundDetailStrength * gdFade );
		}
	}`,
      ],
      // Grass and soil are matte: at the grazing angles a low sun ahead makes, the stock Fresnel term turned the whole
      // field into a pale, glossy sheet
      [
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>\n\tmaterial.specularColor *= ${SPECULAR.toFixed(2)};\n\tmaterial.specularColorBlended *= ${SPECULAR.toFixed(2)};\n\tmaterial.specularF90 *= ${SPECULAR.toFixed(2)};`,
      ],
    ], "ground detail fragment");
  };
  std.customProgramCacheKey = () => "ground-detail-v3";
  std.needsUpdate = true;
  applyNodePatch("ground-detail", std, {
    map: detail,
    tileM: extras.tileM,
    mean: uniforms.groundDetailMean.value,
    strength: STRENGTH,
    fadeNearM: FADE_NEAR_M,
    fadeFarM: FADE_FAR_M,
    specular: SPECULAR,
    quality: surfaceQuality,
    motion: surfaceMotion,
    motionFadeTiles: SURFACE_MOTION_FADE_TILES,
  });
  // After the ground's own patch (its WebGPU hooks start afresh)
  applySurfaceDetail(std, "grass");
}
