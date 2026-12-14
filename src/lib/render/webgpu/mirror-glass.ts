import * as THREE from "three/webgpu";
import {
  cameraWorldMatrix,
  float,
  isolate,
  materialEnvIntensity,
  normalView,
  normalWorld,
  normalize,
  pmremTexture,
  positionViewDirection,
  pow4,
  roughness,
  vec3,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";

/*
 * car-materials.ts' MIRROR_GLASS_PATCH on WebGPU: the LC26 wing mirrors' environment reflection squeezed toward the
 * horizon and lifted, so the glass seen from above shows the bright horizon behind the car, not the dark ground.
 *
 * three's EnvironmentNode picks the reflection direction itself (its radiance context's getUV), so the node material
 * gets its own `setupEnvironment` (copied across by NodeLibrary.fromMaterial, as the material hooks are) whose
 * environment node builds the same light with the lifted direction: three's PMREM of the same texture, its level from
 * the roughness, the irradiance unchanged.
 */

interface MirrorArgs {
  /** The reflection's vertical component is scaled by this ... */
  squeeze: number;
  /** ... and this added before it is normalised */
  lift: number;
}

type F = THREE.Node<"float">;
type V3 = THREE.Node<"vec3">;
interface EnvNodeLike {
  envNode: THREE.Node & { isTextureNode?: boolean; isMaterialReferenceNode?: boolean };
  updateBeforeType: string;
  _pmremNode: THREE.Node | null;
  _getPMREMNodeCache(renderer: unknown): WeakMap<object, THREE.Node>;
  _getEnvTexture(builder: unknown): THREE.Texture;
  setup(builder: THREE.NodeBuilder): unknown;
}
type Ctx = { radiance: { addAssign(n: unknown): void }; iblIrradiance: { addAssign(n: unknown): void } };

registerNodePatch("lc26-mirror-glass", (material, ...args) => {
  const a = args[0] as MirrorArgs;
  (material as unknown as Record<string, unknown>).setupEnvironment = function (this: object, builder: THREE.NodeBuilder) {
    const own = Object.getPrototypeOf(this).setupEnvironment as (this: object, b: THREE.NodeBuilder) => EnvNodeLike | null;
    const env = own.call(this, builder);
    if (!env) return env;
    env.setup = function (this: EnvNodeLike, b: THREE.NodeBuilder) {
      let envNode: THREE.Node = this.envNode;
      // As EnvironmentNode.setup: a texture's prefiltered copy, shared per renderer, refreshed when the texture changes
      if (this.envNode.isTextureNode || this.envNode.isMaterialReferenceNode) {
        const cache = this._getPMREMNodeCache((b as unknown as { renderer: unknown }).renderer);
        let pmrem = cache.get(this.envNode);
        if (pmrem === undefined) {
          pmrem = pmremTexture(this._getEnvTexture(b)) as unknown as THREE.Node;
          cache.set(this.envNode, pmrem);
        }
        this._pmremNode = pmrem;
        this.updateBeforeType = this.envNode.isMaterialReferenceNode ? THREE.NodeUpdateType.OBJECT : THREE.NodeUpdateType.RENDER;
        envNode = pmrem;
      }
      const n = normalView as unknown as V3;
      const mirrored = (positionViewDirection as unknown as V3).negate().reflect(n);
      const world = pow4(roughness as unknown as F).mix(mirrored, n).normalize().transformDirection(cameraWorldMatrix) as unknown as V3;
      const lifted = normalize(vec3(world.x, world.y.mul(a.squeeze).add(a.lift), world.z));
      const env3 = envNode as unknown as { context(v: object): { mul(n: unknown): THREE.Node & { mul(n: unknown): THREE.Node } } };
      const radiance = isolate(env3.context({ getUV: () => lifted, getTextureLevel: () => roughness }).mul(materialEnvIntensity));
      const irradiance = isolate(
        env3.context({ getUV: () => normalWorld, getTextureLevel: () => float(1.0) }).mul(Math.PI).mul(materialEnvIntensity)
      );
      const ctx = (b as unknown as { context: Ctx }).context;
      ctx.radiance.addAssign(radiance);
      ctx.iblIrradiance.addAssign(irradiance);
      return undefined;
    };
    return env;
  };
});
