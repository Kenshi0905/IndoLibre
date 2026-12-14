import * as THREE from "three";
import { BlendFunction, Effect, Pass } from "postprocessing";
import { AO } from "./lighting-look";

/*
 * Screen-space ambient occlusion on WebGL (Medium / High; lighting-look.ts AO). Three steps per frame, each a
 * full-screen triangle at half resolution:
 *   1. Occlusion: from the scene's depth (the composer's input buffer, read right after the scene render), each pixel
 *      takes its view position and a normal from its neighbours, and an SAO-style estimator gathers what stands
 *      above it within AO.radiusM along a spiral (rotated per pixel by interleaved gradient noise). Writes the
 *      occlusion and the pixel's view distance.
 *   2-3. A separable depth-aware blur (the noise out, the edges kept).
 * The terminal post pass multiplies it in (AoCompositeEffect, before bloom and tone mapping): a joint bilateral
 * upsample against the full-resolution depth, faded out with distance, skipped on the sky, and bright pixels keep
 * their light (lamps, glints), so it reads as occluded ambient light.
 *
 * The scene buffer's depth texture is resolved by three after the scene render (also with MSAA), and nothing writes
 * it before the terminal pass, so the composite reads the same texture. Reversed depth (WebGL2 ZERO_TO_ONE): clip Z
 * is the depth itself, the sky sits at 0.
 */

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

const COMMON = /* glsl */ `
uniform highp sampler2D tDepth;
uniform mat4 uProjInv;
uniform float uReversed;
float lcDepth(vec2 uv) { return texture2D(tDepth, uv).r; }
bool lcIsSky(float d) { return uReversed > 0.5 ? d <= 1e-7 : d >= 1.0 - 1e-7; }
vec3 lcViewPos(vec2 uv, float d) {
  float z = uReversed > 0.5 ? d : d * 2.0 - 1.0;
  vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, z, 1.0);
  return p.xyz / p.w;
}`;

function occlusionMaterial(samples: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: "ScreenAo.occlusion",
    defines: { SAMPLES: samples, TURNS: AO.spiralTurns.toFixed(1) },
    uniforms: {
      tDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uReversed: { value: 1 },
      uFullSize: { value: new THREE.Vector2(1, 1) },
      uProjScale: { value: 1 },
      uRadius: { value: AO.radiusM },
      uBias: { value: AO.biasM },
      uAngleBias: { value: AO.angleBias },
      uIntensity: { value: AO.intensity },
      uMaxPx: { value: 100 },
    },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
${COMMON}
uniform vec2 uFullSize;
uniform float uProjScale;
uniform float uRadius;
uniform float uBias;
uniform float uAngleBias;
uniform float uIntensity;
uniform float uMaxPx;
varying vec2 vUv;
float lcIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// A full-resolution depth texel's centre: the half-resolution pass's pixels fall on the depth's texel corners, where
// the nearest read is a coin toss row by row; a position rebuilt at the corner from a neighbour's depth sits off the
// surface, and on a road seen at a grazing angle that drew bands across it
vec2 lcSnap(vec2 uv) { return (floor(uv * uFullSize) + 0.5) / uFullSize; }
void main() {
  vec2 uv0 = lcSnap(vUv);
  float d = lcDepth(uv0);
  if (lcIsSky(d)) { gl_FragColor = vec4(1.0, 65000.0, 0.0, 1.0); return; }
  vec3 p = lcViewPos(uv0, d);
  vec2 t = 1.0 / uFullSize;
  vec3 pr = lcViewPos(uv0 + vec2(t.x, 0.0), lcDepth(uv0 + vec2(t.x, 0.0)));
  vec3 pl = lcViewPos(uv0 - vec2(t.x, 0.0), lcDepth(uv0 - vec2(t.x, 0.0)));
  vec3 pu = lcViewPos(uv0 + vec2(0.0, t.y), lcDepth(uv0 + vec2(0.0, t.y)));
  vec3 pd = lcViewPos(uv0 - vec2(0.0, t.y), lcDepth(uv0 - vec2(0.0, t.y)));
  // The flatter side of each pair, so a silhouette's step doesn't tilt the normal
  vec3 dx = abs(pr.z - p.z) < abs(p.z - pl.z) ? pr - p : p - pl;
  vec3 dy = abs(pu.z - p.z) < abs(p.z - pd.z) ? pu - p : p - pd;
  vec3 n = normalize(cross(dx, dy));
  if (dot(n, p) > 0.0) n = -n;
  float dist = -p.z;
  float rPx = min(uRadius * uProjScale / dist, uMaxPx);
  if (rPx < 1.0) { gl_FragColor = vec4(1.0, dist, 0.0, 1.0); return; }
  float phi = lcIgn(gl_FragCoord.xy) * 6.2831853;
  float r2 = uRadius * uRadius;
  float bias = uBias * (1.0 + dist * 0.05);
  float sum = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float a = (float(i) + 0.5) / float(SAMPLES);
    float ang = a * TURNS * 6.2831853 + phi;
    vec2 suv = lcSnap(uv0 + vec2(cos(ang), sin(ang)) * (a * rPx) * t);
    if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) continue;
    float sd = lcDepth(suv);
    if (lcIsSky(sd)) continue;
    vec3 v = lcViewPos(suv, sd) - p;
    float vv = dot(v, v);
    float f = max(r2 - vv, 0.0);
    sum += f * f * f * max((dot(v, n) - uAngleBias * sqrt(vv) - bias) / (vv + 0.01), 0.0);
  }
  float ao = max(0.0, 1.0 - sum * uIntensity * 5.0 / (r2 * r2 * r2 * float(SAMPLES)));
  gl_FragColor = vec4(ao, dist, 0.0, 1.0);
}`,
    depthTest: false,
    depthWrite: false,
  });
}

function blurMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: "ScreenAo.blur",
    defines: { TAPS: AO.blurTaps },
    uniforms: { tAo: { value: null }, uStep: { value: new THREE.Vector2() }, uDepthShare: { value: AO.blurDepthShare } },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
uniform sampler2D tAo;
uniform vec2 uStep;
uniform float uDepthShare;
varying vec2 vUv;
void main() {
  vec2 c = texture2D(tAo, vUv).rg;
  float tol = c.g * uDepthShare + 0.05;
  float sum = c.r;
  float wsum = 1.0;
  for (int i = 1; i <= TAPS; i++) {
    float g = exp(-float(i * i) / float(TAPS * TAPS) * 2.0);
    for (int s = -1; s <= 1; s += 2) {
      vec2 o = texture2D(tAo, vUv + uStep * float(i * s)).rg;
      float w = g * max(0.0, 1.0 - abs(o.g - c.g) / tol);
      sum += o.r * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
}`,
    depthTest: false,
    depthWrite: false,
  });
}

/** Multiplies the blurred occlusion into the scene's light (a terminal pass's effect, ahead of bloom and the tone mapping) */
export class AoCompositeEffect extends Effect {
  constructor() {
    super(
      "AoCompositeEffect",
      /* glsl */ `
${COMMON}
uniform sampler2D tAo;
uniform vec2 uAoTexel;
uniform float uAoOn;
uniform float uDebug;
uniform vec2 uFade;
uniform vec3 uNearFade;
uniform vec2 uKeep;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  outputColor = inputColor;
  if (uAoOn < 0.5) return;
  float d = lcDepth(uv);
  if (lcIsSky(d)) { if (uDebug > 0.5) outputColor = vec4(1.0); return; }
  float z = -lcViewPos(uv, d).z;
  // Joint bilateral upsample: the four half-resolution texels round this pixel, weighted by how close their depth is
  vec2 f = uv / uAoTexel - 0.5;
  vec2 base = (floor(f) + 0.5) * uAoTexel;
  vec2 w = fract(f);
  float sum = 0.0;
  float wsum = 0.0;
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      vec2 o = texture2D(tAo, base + vec2(float(i), float(j)) * uAoTexel).rg;
      float bw = (i == 0 ? 1.0 - w.x : w.x) * (j == 0 ? 1.0 - w.y : w.y);
      float dw = 1.0 / (0.02 + abs(o.g - z) / max(z, 0.1));
      sum += o.r * bw * dw;
      wsum += bw * dw;
    }
  }
  float ao = wsum > 0.0 ? sum / wsum : 1.0;
  float nearFade = mix(uNearFade.z, 1.0, smoothstep(uNearFade.x, uNearFade.y, z));
  float fade = (1.0 - smoothstep(uFade.x, uFade.y, z)) * nearFade;
  float keep = smoothstep(uKeep.x, uKeep.y, dot(inputColor.rgb, vec3(0.2126, 0.7152, 0.0722)));
  float a = mix(1.0, ao, fade * (1.0 - keep));
  if (uDebug > 0.5) { outputColor = vec4(vec3(mix(1.0, ao, fade)) * 0.6, 1.0); return; }
  outputColor = vec4(inputColor.rgb * a, inputColor.a);
}`,
      {
        blendFunction: BlendFunction.SRC,
        uniforms: new Map<string, THREE.Uniform>([
          ["tDepth", new THREE.Uniform(null)],
          ["uProjInv", new THREE.Uniform(new THREE.Matrix4())],
          ["uReversed", new THREE.Uniform(1)],
          ["tAo", new THREE.Uniform(null)],
          ["uAoTexel", new THREE.Uniform(new THREE.Vector2(1, 1))],
          ["uAoOn", new THREE.Uniform(0)],
          ["uDebug", new THREE.Uniform(0)],
          ["uFade", new THREE.Uniform(new THREE.Vector2(AO.fadeStartM, AO.fadeEndM))],
          ["uNearFade", new THREE.Uniform(new THREE.Vector3(AO.nearStartM, AO.nearEndM, AO.nearFloor))],
          ["uKeep", new THREE.Uniform(new THREE.Vector2(AO.keepLumStart, AO.keepLumEnd))],
        ]),
      }
    );
  }
}

/**
 * The occlusion pass: put it right after the scene render (it reads the input buffer's depth and leaves the colour
 * alone), and one AoCompositeEffect per terminal pass of the same chain.
 */
export class ScreenAoPass extends Pass {
  private readonly occlusion: THREE.ShaderMaterial[];
  private readonly blur = blurMaterial();
  private readonly targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly composites: AoCompositeEffect[] = [];
  private samplesIndex = 0;
  private on = false;
  private debug = false;
  private readonly fullSize = new THREE.Vector2(1, 1);

  constructor(
    private viewCamera: THREE.Camera,
    private readonly reversedDepth: boolean
  ) {
    super("ScreenAoPass");
    this.needsSwap = false;
    this.needsDepthTexture = true;
    this.enabled = false;
    this.occlusion = [occlusionMaterial(AO.samplesHigh), occlusionMaterial(AO.samplesMedium)];
    const rt = () =>
      new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
    this.targets = [rt(), rt()];
    this.fullscreenMaterial = this.occlusion[0];
  }

  /** A composite for one terminal pass; kept in step with this pass (on, debug, the texture it reads) */
  createComposite(): AoCompositeEffect {
    const fx = new AoCompositeEffect();
    fx.uniforms.get("uReversed")!.value = this.reversedDepth ? 1 : 0;
    fx.uniforms.get("tAo")!.value = this.targets[0].texture;
    this.composites.push(fx);
    this.syncComposite(fx);
    return fx;
  }

  setViewCamera(camera: THREE.Camera): void {
    this.viewCamera = camera;
  }

  /** On or off, with High's or Medium's sample count; `debug` shows the raw occlusion */
  setMode(on: boolean, high: boolean, debug = false): void {
    this.on = on;
    this.enabled = on;
    this.samplesIndex = high ? 0 : 1;
    this.debug = debug;
    for (const fx of this.composites) this.syncComposite(fx);
  }

  private syncComposite(fx: AoCompositeEffect): void {
    fx.uniforms.get("uAoOn")!.value = this.on ? 1 : 0;
    fx.uniforms.get("uDebug")!.value = this.debug ? 1 : 0;
  }

  override setDepthTexture(): void {
    // Reads the scene buffer's own depth (render()), not the composer's copy, which is only filled for the clouds
  }

  override setSize(width: number, height: number): void {
    this.fullSize.set(Math.max(1, width), Math.max(1, height));
    const w = Math.max(1, Math.ceil(width / 2));
    const h = Math.max(1, Math.ceil(height / 2));
    for (const t of this.targets) t.setSize(w, h);
    for (const fx of this.composites) (fx.uniforms.get("uAoTexel")!.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget): void {
    const depth = inputBuffer.depthTexture;
    const cam = this.viewCamera as THREE.PerspectiveCamera;
    if (!depth || !cam.isPerspectiveCamera) return;
    const occ = this.occlusion[this.samplesIndex];
    const u = occ.uniforms;
    u.tDepth.value = depth;
    u.uProjInv.value.copy(cam.projectionMatrixInverse);
    u.uReversed.value = this.reversedDepth ? 1 : 0;
    u.uFullSize.value.copy(this.fullSize);
    // Pixels per metre at 1 m in front of the camera
    u.uProjScale.value = cam.projectionMatrix.elements[5] * this.fullSize.y * 0.5;
    u.uMaxPx.value = AO.maxRadiusShare * this.fullSize.y;
    for (const fx of this.composites) {
      fx.uniforms.get("tDepth")!.value = depth;
      (fx.uniforms.get("uProjInv")!.value as THREE.Matrix4).copy(cam.projectionMatrixInverse);
    }
    const [a, b] = this.targets;
    this.fullscreenMaterial = occ;
    renderer.setRenderTarget(a);
    renderer.render(this.scene!, this.camera!);
    this.fullscreenMaterial = this.blur;
    const bu = this.blur.uniforms;
    bu.tAo.value = a.texture;
    bu.uStep.value.set(1 / a.width, 0);
    renderer.setRenderTarget(b);
    renderer.render(this.scene!, this.camera!);
    bu.tAo.value = b.texture;
    bu.uStep.value.set(0, 1 / a.height);
    renderer.setRenderTarget(a);
    renderer.render(this.scene!, this.camera!);
  }

  override dispose(): void {
    for (const m of this.occlusion) m.dispose();
    this.blur.dispose();
    for (const t of this.targets) t.dispose();
    super.dispose();
  }
}
