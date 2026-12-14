import * as THREE from "three";
import { isWebGPURenderer } from "./webgpu-renderer";
import { patchShader } from "./shader-patch";

let fastHeldShadowInstalled = false;

/**
 * WebGL: off-screen passes (the reflection probe, the mirrors) sample the held sun shadow with one hardware-PCF tap
 * instead of the main view's soft shadow. Off by default: on High it swaps the mirrors' soft (PCSS) shadow edges for
 * hard ones, a visible change; `true` is the A/B variant.
 */
export const WEBGL_HELD_SHADOW_ONE_TAP = false;

/**
 * Patches three's PCF `getShadow` once (before the first lit material compiles) so `shadowRadius <= 0` takes a single
 * hardware-PCF tap instead of the 5-tap Vogel+IGN loop (and `lcSunShadowSoft` in soft-sun-shadow.ts already skips its
 * 24-tap PCSS when `shadowRadius <= 6.0`). Used while `ShadowHold` is active on WebGL off-screen passes (mirrors and
 * reflection probe), leaving the main view's shadow sampling unchanged.
 */
function installFastHeldShadows(): void {
  if (fastHeldShadowInstalled) return;
  fastHeldShadowInstalled = true;
  THREE.ShaderChunk.shadowmap_pars_fragment = patchShader(
    THREE.ShaderChunk.shadowmap_pars_fragment,
    [
      [
        "\t\t\t\tvec2 texelSize = vec2( 1.0 ) / shadowMapSize;\n\t\t\t\tvec2 radius = shadowRadius * texelSize;",
        `\t\t\t\tif ( shadowRadius <= 0.0 ) {
\t\t\t\t\treturn mix( 1.0, texture( shadowMap, vec3( shadowCoord.xy, shadowCoord.z ) ), shadowIntensity );
\t\t\t\t}
\t\t\t\tvec2 texelSize = vec2( 1.0 ) / shadowMapSize;
\t\t\t\tvec2 radius = shadowRadius * texelSize;`,
      ],
    ],
    "fast held shadow"
  );
}

/**
 * Off-screen views (the cars' reflection probe, the mirrors) reuse the shadow map the main view drew, rather than
 * drawing the scene into it again from their own camera. WebGL has one switch for that, `renderer.shadowMap.autoUpdate`
 * (with `WEBGL_HELD_SHADOW_ONE_TAP`, it also drops held lights' `shadow.radius` to 0 so off-screen passes take 1-tap
 * hardware PCF instead of High's 24-tap soft shadow or 5-tap Vogel PCF). The WebGPU renderer has no global switch:
 * each shadow-casting light at the scene's top level (the sun) is held through its own `shadow.autoUpdate`. Nothing is
 * allocated per hold.
 */
/**
 * Shadow-casting lights below the scene's top level that off-screen views hold too (Ultra's shaped headlight on the
 * player's car): add while they cast, remove after
 */
export const heldShadows = new Set<THREE.LightShadow>();

export class ShadowHold {
  private readonly held: THREE.LightShadow[] = [];
  private readonly heldRadiusShadows: THREE.LightShadow[] = [];
  private readonly heldRadii: number[] = [];
  private prevAutoUpdate = true;
  private holding = false;

  constructor() {
    if (WEBGL_HELD_SHADOW_ONE_TAP) installFastHeldShadows();
  }

  hold(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    if (this.holding) return;
    this.holding = true;
    this.prevAutoUpdate = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    if (!isWebGPURenderer(renderer)) {
      if (!WEBGL_HELD_SHADOW_ONE_TAP) return;
      for (const child of scene.children) {
        const light = child as THREE.DirectionalLight;
        if (!light.isLight || !light.castShadow || !light.shadow) continue;
        if (light.shadow.radius > 0) {
          this.heldRadiusShadows.push(light.shadow);
          this.heldRadii.push(light.shadow.radius);
          light.shadow.radius = 0;
        }
      }
      for (const shadow of heldShadows) {
        if (shadow.radius > 0) {
          this.heldRadiusShadows.push(shadow);
          this.heldRadii.push(shadow.radius);
          shadow.radius = 0;
        }
      }
      return;
    }
    for (const child of scene.children) {
      const light = child as THREE.DirectionalLight;
      if (!light.isLight || !light.castShadow || !light.shadow?.autoUpdate) continue;
      light.shadow.autoUpdate = false;
      this.held.push(light.shadow);
    }
    for (const shadow of heldShadows) {
      if (!shadow.autoUpdate) continue;
      shadow.autoUpdate = false;
      this.held.push(shadow);
    }
  }

  release(renderer: THREE.WebGLRenderer): void {
    if (!this.holding) return;
    this.holding = false;
    renderer.shadowMap.autoUpdate = this.prevAutoUpdate;
    for (let i = 0; i < this.heldRadiusShadows.length; i++) {
      this.heldRadiusShadows[i].radius = this.heldRadii[i];
    }
    this.heldRadiusShadows.length = 0;
    this.heldRadii.length = 0;
    for (const shadow of this.held) shadow.autoUpdate = true;
    this.held.length = 0;
  }
}
