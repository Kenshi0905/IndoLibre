import * as THREE from "three";
import { patchShader } from "./shader-patch";
import { SOFT_SHADOW } from "./lighting-look";
import { leverOn } from "./shader-levers";

/*
 * The sun's soft shadows on WebGL (lighting-look.ts SOFT_SHADOW): three's cascaded sun shadow (SunLightShadow) samples
 * each cascade with a fixed 5-tap Vogel PCF of `shadow.radius` texels. On High the cascade lookup takes a penumbra
 * that grows with the distance from the caster to where its shadow falls instead:
 *   1. Blocker estimate. The atlas is a comparison texture (no raw depth to average), so a few taps round the pixel
 *      compare at the receiver's depth and at depths SOFT_SHADOW.probeM metres nearer the sun: what is still occluded
 *      there stands at least that far above. The bands between the offsets give a mean blocker distance.
 *   2. Filter. That distance times the sun's apparent size (SOFT_SHADOW.sunDiameterDeg x softness) is the penumbra in
 *      metres; each cascade's own metres-per-texel (read from its shadow matrix) turns it into texels, so the
 *      softness doesn't jump at a cascade split. 8 Vogel taps of hardware PCF at that radius.
 * The mode rides on the existing `shadowRadius` uniform (no recompile when it changes): a radius over
 * SOFT_SHADOW_RADIUS_GATE is High's soft mode (and is its largest kernel, which SunLightShadow insets each atlas tile
 * by), under it three's fixed PCF as before.
 */

/** `shadow.radius` while soft: the largest kernel (texels), so the atlas tiles are inset for it */
export const SOFT_SHADOW_RADIUS = SOFT_SHADOW.maxTexels;
/** `shadow.radius` of the fixed PCF edge (Medium, and High with soft shadows off) */
export const PCF_SHADOW_RADIUS = 2.5;
const SOFT_SHADOW_RADIUS_GATE = 6.0;

let installed = false;

const f = (n: number) => n.toFixed(4);

/** Patches three's shadow chunk once (before the first lit material compiles) */
export function installSoftSunShadows(): void {
  if (installed) return;
  installed = true;
  const [p0, p1, p2] = SOFT_SHADOW.probeM;
  const [b0, b1, b2, b3] = SOFT_SHADOW.bandM;
  const tanSun = Math.tan(THREE.MathUtils.degToRad(SOFT_SHADOW.sunDiameterDeg * SOFT_SHADOW.softness));
  const early = leverOn("shadow");
  const soft = /* glsl */ `
		float lcSunShadowSoft( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float maxRadius, mat4 m, vec4 worldPosition ) {
			vec4 sc = m * worldPosition;
			sc.xyz /= sc.w;
			// atlas uv and depth per metre, from the cascade's own matrix
			float uvPerM = length( vec3( m[ 0 ][ 0 ], m[ 1 ][ 0 ], m[ 2 ][ 0 ] ) );
			float depthPerM = length( vec3( m[ 0 ][ 2 ], m[ 1 ][ 2 ], m[ 2 ][ 2 ] ) );
			#ifdef USE_REVERSED_DEPTH_BUFFER
				sc.z -= shadowBias;
				float toSun = 1.0;
			#else
				sc.z += shadowBias;
				float toSun = - 1.0;
			#endif
			bool inFrustum = sc.x >= 0.0 && sc.x <= 1.0 && sc.y >= 0.0 && sc.y <= 1.0 && sc.z <= 1.0;
			if ( ! inFrustum ) return 1.0;
			vec2 texel = vec2( 1.0 ) / shadowMapSize;
			float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
			vec2 search = ${f(SOFT_SHADOW.searchTexels)} * texel;
			vec3 d = toSun * depthPerM * vec3( ${f(p0)}, ${f(p1)}, ${f(p2)} );
${
    early
      ? `			// the search at the receiver's depth first: nothing above within it, lit (most pixels stop here, after 4 of
			// the 16 taps). Each component sums its taps in the same order as one loop would: the same result
			vec4 occ = vec4( 0.0 );
			vec2 at[ 4 ];
			for ( int i = 0; i < 4; i ++ ) {
				at[ i ] = sc.xy + vogelDiskSample( i, 4, phi ) * search;
				occ.x += 1.0 - texture( shadowMap, vec3( at[ i ], sc.z ) );
			}
			if ( occ.x < 1e-3 ) return 1.0;
			for ( int i = 0; i < 4; i ++ ) {
				occ.yzw += vec3( 1.0 ) - vec3(
					texture( shadowMap, vec3( at[ i ], sc.z + d.x ) ),
					texture( shadowMap, vec3( at[ i ], sc.z + d.y ) ),
					texture( shadowMap, vec3( at[ i ], sc.z + d.z ) )
				);
			}
			float blockerM = ( ${f(b0)} * ( occ.x - occ.y ) + ${f(b1)} * ( occ.y - occ.z ) + ${f(b2)} * ( occ.z - occ.w ) + ${f(b3)} * occ.w ) / occ.x;
			float radius = clamp( 0.5 * blockerM * ${f(tanSun)} * uvPerM * shadowMapSize.x, ${f(SOFT_SHADOW.minTexels)}, maxRadius );`
      : `			vec4 occ = vec4( 0.0 );
			for ( int i = 0; i < 4; i ++ ) {
				vec2 at = sc.xy + vogelDiskSample( i, 4, phi ) * search;
				occ += vec4( 1.0 ) - vec4(
					texture( shadowMap, vec3( at, sc.z ) ),
					texture( shadowMap, vec3( at, sc.z + d.x ) ),
					texture( shadowMap, vec3( at, sc.z + d.y ) ),
					texture( shadowMap, vec3( at, sc.z + d.z ) )
				);
			}
			// nothing above within the search: lit
			if ( occ.x < 1e-3 ) return 1.0;
			float blockerM = ( ${f(b0)} * ( occ.x - occ.y ) + ${f(b1)} * ( occ.y - occ.z ) + ${f(b2)} * ( occ.z - occ.w ) + ${f(b3)} * occ.w ) / occ.x;
			float radius = clamp( 0.5 * blockerM * ${f(tanSun)} * uvPerM * shadowMapSize.x, ${f(SOFT_SHADOW.minTexels)}, maxRadius );`
  }
			vec2 r = radius * texel;
			float s = 0.0;
			for ( int i = 0; i < 8; i ++ ) s += texture( shadowMap, vec3( sc.xy + vogelDiskSample( i, 8, phi ) * r, sc.z ) );
			return mix( 1.0, s * 0.125, shadowIntensity );
		}
`;
  THREE.ShaderChunk.shadowmap_pars_fragment = patchShader(
    THREE.ShaderChunk.shadowmap_pars_fragment,
    [
      // after the PCF getShadow (it needs vogelDiskSample and interleavedGradientNoise), ahead of getSunShadow
      // (three's build strips the chunk's blank lines: anchored on the function alone, inside its #if)
      ["float getSunShadow(", `#if defined( SHADOWMAP_TYPE_PCF )\n${soft}\n#endif\n\t\tfloat getSunShadow(`],
      [
        "\t\t\t\t\tfloat cascadeShadow = getShadow(",
        `\t\t\t\t\tfloat cascadeShadow;
					#if defined( SHADOWMAP_TYPE_PCF )
					if ( sunLightShadow.shadowRadius > ${f(SOFT_SHADOW_RADIUS_GATE)} ) cascadeShadow = lcSunShadowSoft( shadowMap, sunLightShadow.shadowMapSize, sunLightShadow.shadowIntensity, sunLightShadow.shadowBias, sunLightShadow.shadowRadius, sunShadowMatrix[ cascadeOffset + i ], shadowWorldPosition ); else
					#endif
					cascadeShadow = getShadow(`,
      ],
    ],
    "soft sun shadow"
  );
  if (!early) return;
  // The sun's lookup only where its light lands: a face turned from the sun (its own and its clear coat's normal) gets
  // none of it (every direct term here scales with the clamped N.L), nor does a key light that is out (the venue map
  // scales it to 0 in a tunnel) or a shadow at zero strength, so their lookup changed nothing
  THREE.ShaderChunk.lights_fragment_begin = patchShader(
    THREE.ShaderChunk.lights_fragment_begin,
    [
      [
        "directLight.color *= ( directLight.visible && receiveShadow ) ? getSunShadow( sunShadowMap[ i ], sunLightShadow, UNROLLED_LOOP_INDEX ) : 1.0;",
        `#ifdef USE_CLEARCOAT
		bool lcSunFaces = dot( geometryNormal, directLight.direction ) > 0.0 || dot( geometryClearcoatNormal, directLight.direction ) > 0.0;
		#else
		bool lcSunFaces = dot( geometryNormal, directLight.direction ) > 0.0;
		#endif
		directLight.color *= ( directLight.visible && receiveShadow && lcSunFaces && sunLightShadow.shadowIntensity > 0.0 && dot( directLight.color, vec3( 1.0 ) ) > 0.0 ) ? getSunShadow( sunShadowMap[ i ], sunLightShadow, UNROLLED_LOOP_INDEX ) : 1.0;`,
      ],
    ],
    "sun shadow where the sun lands"
  );
}
