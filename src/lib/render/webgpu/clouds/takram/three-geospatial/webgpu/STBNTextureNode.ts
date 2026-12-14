// @ts-nocheck: vendored takram source, written against its own build typings rather than @types/three 0.187
import { hashString } from '../../../node-utils'
import { Fn, frameId, nodeImmutable, screenCoordinate, vec3 } from 'three/tsl'
import {
  Data3DTexture,
  NearestFilter,
  RedFormat,
  RepeatWrapping,
  Texture3DNode,
  type NodeBuilder
} from 'three/webgpu'

import { createJitterTexture } from '../../../textures/loadBakedCloudTextures'
import { DEFAULT_STBN_URL } from '../constants'

const emptyTexture3D = /*#__PURE__*/ (() => {
  const texture = new Data3DTexture(new Uint8Array(1))
  texture.format = RedFormat
  // BUG: TextureNode doesn't update these when the texture is swapped.
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.wrapR = RepeatWrapping
  texture.needsUpdate = true
  return texture
})()

// LibreCorsa: the one volume every build of the node samples (see setup)
let jitterTexture: Data3DTexture | null = null

export class STBNTextureNode extends Texture3DNode {
  url = DEFAULT_STBN_URL

  constructor() {
    super(emptyTexture3D)
  }

  override customCacheKey(): number {
    return hashString(this.url)
  }

  override setup(builder: NodeBuilder): unknown {
    // LibreCorsa: the clouds' own generated blue-noise volume (createJitterTexture: the same 128 x 128 x 64 red bytes,
    // nearest and repeating), made once, instead of NVIDIA's STBN, which every build of this node fetched from GitHub
    // again: a request to a third party each time, a 1 MB texture left behind by each, and nothing offline
    jitterTexture ??= createJitterTexture()
    this.value = jitterTexture
    return super.setup(builder)
  }

  override clone(): this {
    // @ts-expect-error Ignore
    const copy = new this.constructor()
    copy.uvNode = this.uvNode
    copy.levelNode = this.levelNode
    copy.biasNode = this.biasNode
    copy.sampler = this.sampler
    copy.depthNode = this.depthNode
    copy.compareNode = this.compareNode
    copy.gradNode = this.gradNode
    copy.offsetNode = this.offsetNode
    return copy
  }
}

export const stbnTexture = /*#__PURE__*/ nodeImmutable(STBNTextureNode)

export const stbn = /*#__PURE__*/ Fn(() => {
  return stbnTexture
    .sample(vec3(screenCoordinate.xy, frameId.mod(64)).div(vec3(128, 128, 64)))
    .r.toConst('stbn')
}).once()()
