import type * as THREE from "three/webgpu";
import {
  abs,
  convertToTexture,
  context,
  exp,
  float,
  floor,
  Fn,
  ivec2,
  luminance,
  max,
  min,
  mix,
  OnAfterRenderPipeline,
  OnBeforeRenderPipeline,
  outputStruct,
  perspectiveDepthToViewZ,
  property,
  texture,
  textureSize,
  uniform,
  uv,
  vec2,
  vec4,
} from "three/tsl";
import TAAUNode from "three/examples/jsm/tsl/display/TAAUNode.js";
import { finiteRgb } from "./sky";
// @ts-expect-error three ships no types for its TAA helpers
import { clipAABB, flickerReduction, sampleCurrentDepth, samplePreviousDepth } from "three/examples/jsm/tsl/utils/TAAUtils.js";

/*
 * three r187's TAAUNode (MIT, three.js authors) with these changes for a racing game, where the camera follows a car
 * at up to 90 m/s:
 *   1. History validity. three's disocclusion test reprojects last frame's depth by the camera's movement only, so a
 *      surface moving with the camera (the followed car, a car alongside) always reads as disoccluded at speed: its
 *      history was thrown away every frame and it was drawn from one low-resolution frame (stair-stepped edges on the
 *      player's own car). The history is kept too when the surface is where it was relative to the camera (its view
 *      depth at the history's position within `CAMERA_RELATIVE` of now): what really appears from behind something
 *      sits at another depth and still starts afresh.
 *   2. Reconstruction where the history is gone: the 3x3 Gaussian is widened by the upscale ratio (a smooth upscale of
 *      that one frame instead of a near-nearest one), back to three's width where history accumulates.
 *   3. Non-finite and over-range input kept out of the history: a NaN or infinite scene pixel (or one past what the
 *      half-float history holds) turned the whole 3x3 neighbourhood's variance into NaN, and the history then spread it
 *      frame after frame into a black disc (seen on the car's engine cover at night). Which surface draws the
 *      non-finite pixel is not known yet.
 *   4. The history read through a Catmull-Rom filter (5 bilinear taps) in place of one bilinear tap: a bilinear read
 *      averages neighbouring texels every frame, so the history blurred a little more each frame it was carried (the
 *      soft boards and fences of a still frame, at Native too). Catmull-Rom keeps the detail; its small overshoot is
 *      clipped to the neighbourhood like the rest of the history.
 * Everything else (jitter, the 9-tap Blackman-Harris reconstruction, variance clipping, the thin-feature lock, the
 * flicker reduction, the seed after a resize) is three's, from its setup().
 */

/** The brightest value the resolve takes (the history is half float: 65504 at most) */
const MAX_HDR = 60000;

/** A surface whose view depth moved less than this share (plus `addM`) between frames is the same surface */
const CAMERA_RELATIVE = { share: 0.03, addM: 0.08 } as const;

type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Builder = Loose;

class RacingTAAUNode extends (TAAUNode as unknown as new (...args: Loose[]) => Loose) {
  /** The output's width (the history target's), for the upscale ratio */
  private readonly outputWidth = uniform(1);

  updateBefore(frame: Loose): void {
    super.updateBefore(frame);
    this.outputWidth.value = (this as Loose)._historyRenderTarget.width;
  }

  setup(builder: Builder): Loose {
    const self = this as Loose;
    self.depthNode.build(builder);
    self.velocityNode.build(builder);
    self.beautyNode.build(builder);

    if (builder.renderPipeline && !builder.context.renderPipelineState.viewOffsetOwner) {
      builder.context.renderPipelineState.viewOffsetOwner = self;
      OnBeforeRenderPipeline(() => {
        // The image it reads now (a render target's or a pass's, or through a stage switch: stage-switch.ts)
        const image = self.beautyNode.value;
        self.setViewOffset(image.width, image.height);
      });
      OnAfterRenderPipeline(() => {
        self.clearViewOffset();
      });
    }

    self._previousDepthRenderTarget.depthTexture.format = self.depthNode.value.format;
    self._previousDepthRenderTarget.depthTexture.type = self.depthNode.value.type;

    const historyNode = texture(self._historyRenderTarget.textures[0]);
    const lockNode = texture(self._historyRenderTarget.textures[1]);
    const colorOutput = property("vec4");
    const lockOutput = property("vec4");
    const outputNode = outputStruct(colorOutput, lockOutput);
    const near = self._cameraNearFar.x;
    const far = self._cameraNearFar.y;

    const resolve = Fn(() => {
      // Loosely typed like three's own JS (its TSL types can't follow a node of `any`)
      const uvNode: Loose = uv();
      const inputSizeF: Loose = vec2(self.beautyNode.size());
      const pIn = uvNode.mul(inputSizeF);
      const closestTapF = pIn.sub(vec2(0.5).add(self._jitterOffset)).round();
      const closestTap = ivec2(closestTapF);

      const currentDepth = sampleCurrentDepth(self.depthNode, closestTapF, self._cameraNearFar);
      const closestDepth = currentDepth.get("closestDepth");
      const closestPositionTexel = currentDepth.get("closestPositionTexel");
      const farthestDepth = currentDepth.get("farthestDepth");

      const offsetUV = self.velocityNode.load(closestPositionTexel).xy.mul(vec2(0.5, -0.5));
      const historyUV = uvNode.sub(offsetUV);
      const previousDepth = samplePreviousDepth(
        self._previousDepthNode,
        historyUV,
        self._previousCameraProjectionMatrixInverse,
        self._previousCameraWorldMatrix,
        self._cameraWorldMatrixInverse,
        self._cameraNearFar,
        self.camera
      );

      const isValidUV = historyUV.greaterThanEqual(0).all().and(historyUV.lessThanEqual(1).all());
      const isEdge = farthestDepth.sub(closestDepth).greaterThan(self.edgeDepthDiff);
      const isDisocclusion = closestDepth.sub(previousDepth).greaterThan(self.depthThreshold);
      // (1) the same surface relative to the camera: last frame's view depth there (its own camera) against now's
      // (closestDepth is standard 0..1 depth here; the previous texture holds the raw, maybe reversed, depth)
      const zNow = near.mul(far).div(far.sub(near).mul(closestDepth).sub(far)).negate();
      const zThen = perspectiveDepthToViewZ(self._previousDepthNode.sample(historyUV).r, near, far).negate();
      const sameSurface = abs(zNow.sub(zThen)).lessThan(zNow.mul(CAMERA_RELATIVE.share).add(CAMERA_RELATIVE.addM));
      const hasValidHistory = isValidUV.and(isEdge.or(isDisocclusion.not()).or(sameSurface));

      // (2) where the history is gone, a wider kernel: the upscale ratio (output over input pixels), at least 1
      const ratio = max(this.outputWidth.div(inputSizeF.x), 1.0);
      const stretch2 = hasValidHistory.select(float(1), ratio.mul(ratio)).toConst();

      const sumColor = vec4(0).toVar();
      const sumWeight = float(0).toVar();
      const moment1 = vec4(0).toVar();
      const moment2 = vec4(0).toVar();
      const offsets = [
        [-1, -1], [0, -1], [1, -1],
        [-1, 0], [0, 0], [1, 0],
        [-1, 1], [0, 1], [1, 1],
      ];
      for (const [x, y] of offsets) {
        const tap = closestTap.add(ivec2(x, y));
        const tapCenter = vec2(tap).add(vec2(0.5).add(self._jitterOffset));
        const delta = pIn.sub(tapCenter);
        const d2 = delta.dot(delta);
        const w = exp(d2.mul(-2.29).div(stretch2));
        const raw = self.beautyNode.load(tap);
        const c = vec4(min(finiteRgb(raw.rgb).max(0), MAX_HDR), raw.a.max(0)); // (3)
        sumColor.addAssign(c.mul(w));
        sumWeight.addAssign(w);
        moment1.addAssign(c);
        moment2.addAssign(c.pow2());
      }
      const currentColor = sumColor.div(sumWeight.max(1e-5));

      const N = float(offsets.length);
      const mean = moment1.div(N);
      const motionFactor = uvNode.sub(historyUV).mul(inputSizeF).length().div(self.maxVelocityLength).saturate();
      const varianceGamma = mix(0.5, 1, motionFactor.oneMinus().pow2());
      const variance = moment2.div(N).sub(mean.pow2()).max(0).sqrt().mul(varianceGamma);
      const minColor = mean.sub(variance);
      const maxColor = mean.add(variance);
      // (4) Catmull-Rom from 5 bilinear taps (the corner taps' weights are small enough to leave out)
      const historySize: Loose = vec2(textureSize(historyNode) as Loose);
      const samplePos: Loose = historyUV.mul(historySize);
      const tc1: Loose = floor(samplePos.sub(0.5)).add(0.5).toVar();
      const f: Loose = samplePos.sub(tc1).toVar();
      const w0: Loose = f.mul(f.mul(f.mul(-0.5).add(1.0)).sub(0.5));
      const w1: Loose = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1.0);
      const w2: Loose = f.mul(f.mul(f.mul(-1.5).add(2.0)).add(0.5));
      const w3: Loose = f.mul(f).mul(f.mul(0.5).sub(0.5));
      const w12: Loose = w1.add(w2).toVar();
      const tc0: Loose = tc1.sub(1.0).div(historySize);
      const tc3: Loose = tc1.add(2.0).div(historySize);
      const tc12: Loose = tc1.add(w2.div(w12)).div(historySize);
      const tap = (x: Loose, y: Loose): Loose => (historyNode as Loose).sample(vec2(x, y)).level(0);
      const cr: Loose = tap(tc12.x, tc0.y)
        .mul(w12.x.mul(w0.y))
        .add(tap(tc0.x, tc12.y).mul(w0.x.mul(w12.y)))
        .add(tap(tc12.x, tc12.y).mul(w12.x.mul(w12.y)))
        .add(tap(tc3.x, tc12.y).mul(w3.x.mul(w12.y)))
        .add(tap(tc12.x, tc3.y).mul(w12.x.mul(w3.y)));
      const crWeight: Loose = w12.x.mul(w0.y).add(w0.x.mul(w12.y)).add(w12.x.mul(w12.y)).add(w3.x.mul(w12.y)).add(w12.x.mul(w3.y));
      const historySample = cr.div(crWeight).max(0);
      const historyColor = vec4(finiteRgb(historySample.rgb), historySample.a); // (3)
      const clippedHistoryColor = clipAABB(mean.clamp(minColor, maxColor), historyColor, minColor, maxColor);

      const currentLuma = luminance(currentColor.rgb);
      const meanLuma = luminance(mean.rgb).toConst();
      const thinFeature = currentLuma.sub(meanLuma).abs().div(meanLuma).smoothstep(0, 0.2);
      const isDepthChanged = closestDepth.sub(previousDepth).abs().greaterThan(self.depthThreshold);
      const canLock = isValidUV.and(isDepthChanged.not());
      const gatedThinFeature = canLock.select(thinFeature, float(0));
      const decay = isDisocclusion.select(0, 0.5);
      const lock = max(gatedThinFeature, lockNode.r.mul(decay)).saturate();
      const lockedHistoryColor = mix(clippedHistoryColor, historyColor, lock);

      const currentWeight = float(self.currentFrameWeight).toVar();
      currentWeight.assign(hasValidHistory.select(currentWeight.add(motionFactor).saturate(), 1));
      const output = flickerReduction(currentColor, lockedHistoryColor, currentWeight);
      colorOutput.assign(output);
      lockOutput.assign(lock);
      return vec4(0);
    });

    const sharedContext = context(builder.getSharedContext());
    self._resolveMaterial.contextNode = sharedContext;
    self._resolveMaterial.colorNode = resolve();
    self._resolveMaterial.outputNode = outputNode;
    self._seedMaterial.colorNode = Fn(() => {
      colorOutput.assign(self.beautyNode.sample(uv()));
      lockOutput.assign(0);
      return vec4(0);
    })();
    self._seedMaterial.contextNode = sharedContext;
    self._seedMaterial.outputNode = outputNode;
    return self._textureNode;
  }
}

/** three's `taau()` with RacingTAAUNode */
export const racingTaau = (beauty: Loose, depth: Loose, velocity: Loose, camera: THREE.Camera): Loose =>
  new RacingTAAUNode(convertToTexture(beauty), depth, velocity, camera);
