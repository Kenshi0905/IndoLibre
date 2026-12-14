import * as THREE from "three";

/**
 * WebGL shader compiles ahead of the draws, in frame-sized pieces where the browser has no
 * KHR_parallel_shader_compile (Firefox).
 *
 * Without that extension three's compileAsync is a plain compile: every new program of the scene is compiled and
 * linked in one go, and the first status read (the draw, or the uniforms' lookup) waits for all of them. Firefox on
 * Windows compiles each through ANGLE's D3D path: ~150 programs at a night start froze the page for 10-20 s in one
 * task, so a cover put up just before never even painted. Here the scene's materials go one at a time, each linked
 * on the spot (its uniforms read), and a piece stops once it has used a frame's budget: one program's link is the
 * most a piece goes over by. The browser paints between pieces.
 *
 * Programs depend on the lights, the fog, the environment and the bound render target, so each piece compiles with
 * the scene's lights (gathered once, handed to three's compile through a stand-in scene that inherits everything else
 * from the real one) and with `target` bound, as the draws will have it. With parallel compile the same view is
 * compiled in one go and waited for, as compileAsync does; either way a view that leaves a subtree out (the
 * reflection probe films without the player's car, and so without its headlights) gets its own programs.
 *
 * The shadow maps' programs are another set: three draws each caster into a shadow map with a depth material it
 * makes from the caster's (its side flipped, its map and cut-off taken over), and only once the caster is in the
 * shadow camera's view. A tree first in the sun's cascade half a lap in compiled there (compileShadowCasters).
 */

/** Whether the renderer links shader programs off the main thread (the plain compileAsync is fine then) */
export function hasParallelCompile(renderer: THREE.WebGLRenderer): boolean {
  return renderer.extensions.has("KHR_parallel_shader_compile");
}

export interface SlicedCompileOptions {
  /** Bound for each piece, as the draws bind it (the composer's scene target) */
  target: THREE.WebGLRenderTarget | null;
  /** The time one piece may take (ms); a piece always takes at least one material */
  budgetMs?: number;
  /** Stops it where it is (the session went, the context was lost) */
  stop?: () => boolean;
  /** After each piece: materials done and the total */
  progress?: (done: number, total: number) => void;
  /** A subtree this view never draws (the probe hides the player's car): its materials and lights are left out */
  leaveOut?: THREE.Object3D | null;
  /** Only this subtree's materials (a car come in), lit by the whole scene */
  only?: THREE.Object3D | null;
  /**
   * With parallel compile: false returns once the programs are made and their links started, without waiting for them
   * (the loading's pipelinesBesideLinks waits for them all at once, drawing what is linked meanwhile)
   */
  wait?: boolean;
  /**
   * Slice the compile across frames even when parallel compile is available (e.g. background circuit warm-up while
   * rendering the showroom), so compiling hundreds of materials never causes a frame hitch.
   */
  sliced?: boolean;
}

type Drawable = THREE.Mesh | THREE.Points | THREE.Line | THREE.Sprite;

/** What in an object, besides its material, picks another program (three's program parameters) */
function objectKey(obj: Drawable): string {
  const g = obj.geometry as THREE.BufferGeometry | undefined;
  const attrs = g ? Object.keys(g.attributes).sort().join(",") : "";
  const morphs = g ? Object.keys(g.morphAttributes).join(",") : "";
  const inst = (obj as THREE.InstancedMesh).isInstancedMesh ? ((obj as THREE.InstancedMesh).instanceColor ? "ic" : "i") : "";
  return `${obj.type}|${attrs}|${morphs}|${inst}`;
}

/**
 * Runs `draw` (a frame through the post chain, say) with every `renderer.render` in it turned into a compile: the
 * programs of everything it would draw, each pass's full-screen materials included, are made and their links started,
 * and nothing is drawn. A render call whose materials all have a current program compiles nothing. With parallel compile the links then run off the main thread; drawn instead, each first use
 * waits for its link inside that one frame. The calls keep their render targets bound, as the draw would have them
 */
let drawnCompiles = 0;

/** Whether a draw is being turned into a compile right now (compileDrawn): the depth pre-pass stays out of it */
export function compilingDrawn(): boolean {
  return drawnCompiles > 0;
}

export function compileDrawn(renderer: THREE.WebGLRenderer, draw: () => void): void {
  const own = Object.prototype.hasOwnProperty.call(renderer, "render");
  const render = renderer.render;
  renderer.render = (scene: THREE.Object3D, camera: THREE.Camera) => {
    // The hooks a draw runs first: some set a material's defines there (the physical sky's and its clouds' take the
    // camera's settings and the target's outputs), which pick its program
    // A compile only where a material drawn has no program yet or changed since its last (three's compile works out
    // every material's program key, a few hundred ms for the whole circuit on a slow CPU): a draw whose materials all
    // have theirs (the scene's, built by the loading's compile) costs a walk over it
    let fresh = false;
    scene.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Points).isPoints && !(o as THREE.Line).isLine && !(o as THREE.Sprite).isSprite) return;
      const sceneArg = scene as THREE.Scene;
      mesh.onBeforeRender(renderer, sceneArg, camera, mesh.geometry, mesh.material as THREE.Material, null as unknown as THREE.Group);
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!m) continue;
        m.onBeforeRender(renderer, sceneArg, camera, mesh.geometry, mesh, null as unknown as THREE.Group);
        if (!fresh) {
          const props = renderer.properties.get(m) as { currentProgram?: unknown; __version?: number };
          fresh = !props.currentProgram || props.__version !== m.version;
        }
      }
    });
    if (fresh) renderer.compile(scene, camera);
  };
  drawnCompiles++;
  try {
    draw();
  } finally {
    drawnCompiles--;
    if (own) renderer.render = render;
    else delete (renderer as { render?: unknown }).render;
  }
}

/**
 * WebGL with parallel compile: runs `compile` (which makes programs without drawing: compileDrawn, three's compile)
 * and waits, a frame at a time, until the programs it made report their links done (at most `maxMs`: a lost context's
 * never do), so the draw after finds them linked rather than waiting on them in its own task
 */
export async function linkedAhead(
  renderer: THREE.WebGLRenderer,
  compile: () => void | Promise<unknown>,
  stop: () => boolean,
  maxMs = 30_000
): Promise<void> {
  type Program = { isReady?: () => boolean };
  const programs = () => (renderer.info as unknown as { programs?: readonly Program[] | null }).programs ?? [];
  const before = new Set(programs());
  await compile();
  const made = programs().filter((p) => !before.has(p));
  const until = performance.now() + maxMs;
  while (!stop() && made.some((p) => p.isReady && !p.isReady()) && performance.now() < until) await afterPaint();
}

/**
 * WebGL: the first use of linked programs (three's getUniforms: the link's diagnostics and the uniforms' and
 * attributes' lookup, ~10-20 ms a big program on ANGLE Metal), done ahead a frame-sized piece at a time, so the frame
 * that first draws them doesn't do it for all of them at once. Only programs whose link is done (one still linking
 * would be waited for here) and still in use (`live`: one let go meanwhile is deleted); those left are left to their
 * first draw
 */
export async function firstUsesAhead(
  programs: readonly { getUniforms(): unknown; isReady?: () => boolean }[],
  live: () => ReadonlySet<unknown>,
  stop: () => boolean,
  progress?: () => void,
  budgetMs = 12
): Promise<void> {
  let t0 = performance.now();
  for (const p of programs) {
    if (stop()) return;
    if (!live().has(p) || (p.isReady && !p.isReady())) continue;
    p.getUniforms();
    if (performance.now() - t0 >= budgetMs) {
      progress?.();
      await afterPaint();
      t0 = performance.now();
    }
  }
}

/** A program as three keeps it, as far as its link and first use go */
export interface LinkingProgram {
  isReady?: () => boolean;
  getUniforms?: () => unknown;
}

export interface BesideLinksOptions {
  /** The programs whose links are waited for (those the compile just made) */
  programs: readonly LinkingProgram[];
  /** The materials drawn ahead as their programs link: what is under this root (hidden objects' too) */
  root: THREE.Object3D;
  /**
   * The views each round draws, each through `renderer.render` into a small stand-in target with the real one's
   * formats and samples (standInTarget): only the round's materials draw, every other draw is skipped
   */
  views: readonly (() => void)[];
  /** Resolves once the GPU has finished what it was given (a fence polled between tasks: no wait on the page) */
  gpuDone: () => Promise<void>;
  stop: () => boolean;
  /** After each poll: the programs linked of the total, the materials drawn ahead so far of those compiled */
  progress?: (linked: number, total: number, drawn: number, materials: number) => void;
  /**
   * Once every program is linked, the drawing ahead goes on to every material if a round drawn while they linked took
   * longer than this per material (ms): the GPU's pipelines are being built (a first visit). The probe's first turn and
   * the warm-up's frame then find them built, instead of queueing them all in one submission that the page waits
   * behind (a full command buffer, a first use). Without it, or on a warm load, it returns once they are linked
   */
  drainSlowerThanMs?: number;
  /** Gives up waiting after this long (a lost context's links never report done) */
  maxMs?: number;
  /** A round's time (ms, its draws and the GPU finishing them) the number of materials per round is sized to */
  roundMs?: number;
  /** Texture bytes a round may upload for the materials it draws */
  uploadBytes?: number;
  textureBytes?: (texture: THREE.Texture) => number;
}

export interface BesideLinksResult {
  rounds: number;
  /** How long the links took from the call (ms), -1 if they never finished */
  linkedMs: number;
  /** Materials drawn ahead after the links were done (drainSlowerThanMs) */
  drawnAfterLinks: number;
  /** Materials drawn ahead */
  drawn: number;
  /** Programs a round's draws made (none expected: each one's link is waited for on the page) */
  madeByDraws: number;
  /** Texture bytes uploaded for the rounds' materials */
  uploadedBytes: number;
}

/**
 * WebGL with parallel compile, while the loading's programs link: the materials whose programs are all linked are
 * drawn ahead into small stand-in targets, a few per round, each round finished on the GPU (a fence) before the next.
 *
 * On ANGLE Metal a program's first draw into a target builds a GPU pipeline for it (for the target's formats and
 * sample count, its blend and its vertex layout), one at a time on the GPU process's main thread: 100-150 ms each on a
 * first visit (an empty shader cache) for the heavier car and road materials. The links run on ANGLE's workers while
 * that thread idles, and the warm-up's draws, which waited for every link, built all the pipelines after them. Drawn
 * here, the linked ones' pipelines are built while the rest link. Nothing waits on the page: each program's first use
 * (its uniforms' lookup, which waits for the GPU process to catch up) is done at a round's start, after the last
 * round's fence, before any draw; a material is drawn only once all its programs report linked and it has not changed
 * since its compile (so its draw makes no program); its textures go up in the round, within a byte budget. The draws'
 * results are thrown away: the views' own frames draw everything again.
 *
 * Returns once every program is linked (or stopped, or after `maxMs`): the warm-up's draws build what is left; with
 * `drainSlowerThanMs` on a first visit, once every material is drawn ahead. A warm load (the links come from the
 * browser's cache) draws nothing here.
 */
export async function pipelinesBesideLinks(renderer: THREE.WebGLRenderer, opts: BesideLinksOptions): Promise<BesideLinksResult> {
  const result: BesideLinksResult = { rounds: 0, linkedMs: -1, drawn: 0, drawnAfterLinks: 0, madeByDraws: 0, uploadedBytes: 0 };
  const start = performance.now();
  const total = opts.programs.length;
  let pending = opts.programs.filter((p) => p.isReady && !p.isReady());
  if (pending.length === 0) {
    result.linkedMs = 0;
    opts.progress?.(total, total, 0, 0);
    return result;
  }
  type MaterialProps = { currentProgram?: LinkingProgram; programs?: Map<string, LinkingProgram>; __version?: number; uniforms?: Parameters<typeof texturesOfMaterial>[1] };
  const props = renderer.properties as unknown as { get(o: object): MaterialProps & { __version?: number } };
  const materials = new Set<THREE.Material>();
  opts.root.traverse((o) => {
    const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite)) return;
    for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) materials.add(m);
  });
  // Each material's version as the compile just left it; those compiled are the ones counted
  const compiledAt = new Map<THREE.Material, number>();
  let compiled = 0;
  for (const m of materials) {
    compiledAt.set(m, m.version);
    if (props.get(m).currentProgram) compiled++;
  }
  const done = new Set<THREE.Material>();
  const linked = new WeakSet<LinkingProgram>();
  const isLinked = (p: LinkingProgram) => {
    if (linked.has(p)) return true;
    if (p.isReady && !p.isReady()) return false;
    linked.add(p);
    return true;
  };
  /**
   * A material whose every program is linked and which has not changed since its compile (its draw finds its program
   * among them, and makes none): three sets `__version` at a material's first draw; one only compiled has none yet,
   * and its version is compared with the one it had here
   */
  const drawable = (m: THREE.Material) => {
    const mp = props.get(m);
    if (!mp.currentProgram || !mp.programs || (mp.__version ?? compiledAt.get(m)) !== m.version) return false;
    for (const p of mp.programs.values()) if (!isLinked(p)) return false;
    return true;
  };
  const isTexture = (v: unknown): v is THREE.Texture => v instanceof THREE.Texture;
  const notUp = (t: THREE.Texture) =>
    !(t as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture && t.version > 0 && props.get(t).__version !== t.version;
  const bytesOf = opts.textureBytes ?? (() => 0);
  const roundMs = opts.roundMs ?? 150;
  const uploadBudget = opts.uploadBytes ?? 32 * 1024 * 1024;
  const programCount = () => (renderer.info as unknown as { programs?: readonly unknown[] | null }).programs?.length ?? 0;
  let perRound = 6;
  /** A round drawn while the programs linked took longer than drainSlowerThanMs per material */
  let slow = false;
  const until = performance.now() + (opts.maxMs ?? 30_000);
  while (!opts.stop() && performance.now() < until) {
    pending = pending.filter((p) => !isLinked(p));
    opts.progress?.(total - pending.length, total, result.drawn, compiled);
    if (pending.length === 0) {
      if (result.linkedMs < 0) result.linkedMs = performance.now() - start;
      if (opts.drainSlowerThanMs === undefined || !slow) break;
    }
    // This round's materials: linked, not drawn yet, their textures within the round's budget
    const round = new Set<THREE.Material>();
    let bytes = 0;
    for (const m of materials) {
      if (round.size >= perRound) break;
      if (done.has(m) || !drawable(m)) continue;
      const ups = [...texturesOfMaterial(m, props.get(m).uniforms, isTexture)].filter(notUp);
      const b = ups.reduce((s, t) => s + bytesOf(t), 0);
      if (round.size > 0 && bytes + b > uploadBudget) continue;
      bytes += b;
      round.add(m);
    }
    if (round.size === 0) {
      // Linked and all drawn (those that can be): done
      if (pending.length === 0) break;
      await afterPaint();
      continue;
    }
    const t0 = performance.now();
    // First uses first (each waits for the GPU process: idle now, past the last round's fence)
    for (const m of round) for (const p of props.get(m).programs?.values() ?? []) p.getUniforms?.();
    for (const m of round) for (const t of texturesOfMaterial(m, props.get(m).uniforms, isTexture)) if (notUp(t)) renderer.initTexture(t);
    result.uploadedBytes += bytes;
    const before = programCount();
    drawOnly(renderer, materials, round, opts.views);
    result.madeByDraws += Math.max(0, programCount() - before);
    for (const m of round) done.add(m);
    result.drawn += round.size;
    if (pending.length === 0) result.drawnAfterLinks += round.size;
    result.rounds++;
    await opts.gpuDone();
    const took = performance.now() - t0;
    if (pending.length > 0 && opts.drainSlowerThanMs !== undefined && took / round.size > opts.drainSlowerThanMs) slow = true;
    perRound = took > roundMs ? Math.max(2, perRound >> 1) : took < roundMs / 2 ? Math.min(64, perRound * 2) : perRound;
  }
  return result;
}

/** A material's textures, its program's uniforms' included (gpu-pace.ts texturesOf, without the import cycle) */
function texturesOfMaterial(
  m: THREE.Material,
  programUniforms: Record<string, { value?: unknown } | null | undefined> | undefined,
  isTexture: (v: unknown) => v is THREE.Texture
): Set<THREE.Texture> {
  const out = new Set<THREE.Texture>();
  for (const v of Object.values(m)) if (isTexture(v)) out.add(v);
  for (const u of [(m as { uniforms?: Record<string, { value?: unknown } | null | undefined> }).uniforms, programUniforms]) {
    if (!u || typeof u !== "object") continue;
    for (const entry of Object.values(u)) {
      const v = entry?.value;
      if (isTexture(v)) out.add(v);
      else if (Array.isArray(v)) for (const x of v) if (isTexture(x)) out.add(x);
    }
  }
  return out;
}

/**
 * Runs each view with only `only`'s materials drawn: the others hidden (`visible` off, so their objects' hooks don't
 * run either), and any other draw on the way (a background, a hook's own render) skipped. The shadow maps are left as
 * they are (their casters' programs are another set, drawn by the warm-up's frame).
 */
function drawOnly(renderer: THREE.WebGLRenderer, all: ReadonlySet<THREE.Material>, only: ReadonlySet<THREE.Material>, views: readonly (() => void)[]): void {
  const hidden: THREE.Material[] = [];
  for (const m of all) {
    if (only.has(m) || !m.visible) continue;
    m.visible = false;
    hidden.push(m);
  }
  const r = renderer as THREE.WebGLRenderer & { renderBufferDirect: (...a: unknown[]) => void };
  const own = Object.prototype.hasOwnProperty.call(r, "renderBufferDirect");
  const direct = r.renderBufferDirect;
  r.renderBufferDirect = function (this: unknown, ...a: unknown[]) {
    if (only.has(a[3] as THREE.Material)) direct.apply(this, a);
  };
  const autoUpdate = renderer.shadowMap.autoUpdate;
  const needsUpdate = renderer.shadowMap.needsUpdate;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = false;
  const prevTarget = renderer.getRenderTarget();
  try {
    for (const view of views) view();
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = autoUpdate;
    renderer.shadowMap.needsUpdate = needsUpdate;
    if (own) r.renderBufferDirect = direct;
    else delete (r as { renderBufferDirect?: unknown }).renderBufferDirect;
    for (const m of hidden) m.visible = true;
  }
}

/**
 * A small render target with `like`'s formats, sample count and depth (a GPU pipeline is built for those, not the
 * size): `height` the real one's (some hooks size what they draw by the target's height: the AI cars' far level)
 */
export function standInTarget(like: THREE.RenderTarget | THREE.WebGLRenderTarget, height = like.height): THREE.WebGLRenderTarget {
  const tex = like.texture;
  const t = new THREE.WebGLRenderTarget(4, Math.max(1, height), {
    type: tex.type,
    format: tex.format as THREE.PixelFormat,
    colorSpace: tex.colorSpace as THREE.ColorSpace,
    samples: like.samples,
    depthBuffer: like.depthBuffer,
    stencilBuffer: like.stencilBuffer,
    generateMipmaps: false,
    minFilter: tex.minFilter,
    magFilter: tex.magFilter,
  });
  const depth = like.depthTexture;
  if (depth) {
    t.depthTexture = new THREE.DepthTexture(4, Math.max(1, height), depth.type);
    t.depthTexture.format = depth.format;
  }
  return t;
}

/** The next frame's start (paint in between), or a timer's where frames have stopped (a hidden page) */
export function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 100);
  });
}

/** One draw to compile: the object (or a stand-in for it wearing another material) and the material */
interface Unit {
  obj: Drawable;
  material: THREE.Material;
  /** The object's own material this one comes from (a material swapped out meanwhile is skipped) */
  source: THREE.Material;
  real: Drawable;
}

/** For one object and one of its materials, what to compile and its key among the others (null: nothing) */
type Pick = (obj: Drawable, material: THREE.Material) => { material: THREE.Material; key: string; standIn?: boolean } | null;

async function compileUnits(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts: SlicedCompileOptions,
  pick: Pick,
  /** Drawn with no scene of their own (three's shadow pass draws into its map with an empty one: no fog) */
  sceneless = false
): Promise<void> {
  const budgetMs = opts.budgetMs ?? 12;
  const leaveOut = opts.leaveOut ?? null;
  const units: Unit[] = [];
  const seen = new Set<string>();
  const left = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === leaveOut) return true;
    return false;
  };
  // three's compile takes every object, shown or not (a pool's hidden meshes draw later)
  (opts.only ?? scene).traverse((o) => {
    const obj = o as Drawable;
    if (!((obj as THREE.Mesh).isMesh || (obj as THREE.Points).isPoints || (obj as THREE.Line).isLine || (obj as THREE.Sprite).isSprite)) return;
    if (leaveOut && left(obj)) return;
    const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
    for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
      const p = pick(obj, m);
      if (!p) continue;
      const key = `${p.key}|${objectKey(obj)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // A stand-in: the object as three sees it (its geometry, instancing, skinning) wearing the other material
      const standIn = p.standIn ? (Object.assign(Object.create(obj), { material: p.material }) as Drawable) : obj;
      units.push({ obj: standIn, material: p.material, source: m, real: obj });
    }
  });
  // The lights as compile gathers them (shown ones on the camera's layers), once for all the pieces: a stand-in for
  // the scene hands them over and inherits the rest (fog, environment) from the real one
  const lights: THREE.Light[] = [];
  scene.traverseVisible((o) => {
    if ((o as THREE.Light).isLight && o.layers.test(camera.layers) && !(leaveOut && left(o))) lights.push(o as THREE.Light);
  });
  const lightsScene = Object.create(scene) as THREE.Scene;
  lightsScene.traverseVisible = (fn: (o: THREE.Object3D) => void) => {
    for (const l of lights) fn(l);
  };
  if (sceneless) {
    lightsScene.fog = null;
    lightsScene.environment = null;
  } else {
    // Snapshot fog and environment synchronously so sliced async turns keep the state captured at call time
    // (e.g. ShowroomGarage.begin() restores scene.fog/environment before later frames run)
    lightsScene.fog = scene.fog;
    lightsScene.environment = scene.environment;
  }
  // The objects' own materials (not their children's) as compile's "scene"; it holds no lights
  let objs: Drawable[] = [];
  const some = {
    traverse: (fn: (o: THREE.Object3D) => void) => {
      for (const o of objs) fn(o);
    },
    traverseVisible: () => {},
  } as unknown as THREE.Object3D;
  type Program = { getUniforms(): unknown; isReady(): boolean };
  const props = renderer.properties as unknown as { get(m: THREE.Material): { currentProgram?: Program } };
  // A material swapped out meanwhile (a model change) is skipped: its new one compiles where it draws
  const current = (u: Unit) => {
    const mat = u.real.material as THREE.Material | THREE.Material[];
    return mat === u.source || (Array.isArray(mat) && mat.includes(u.source));
  };
  const compileNow = () => {
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(opts.target);
    try {
      renderer.compile(some, camera, lightsScene);
    } finally {
      objs = [];
      renderer.setRenderTarget(prevTarget);
    }
  };
  if (hasParallelCompile(renderer)) {
    if (opts.sliced) {
      // Background trickle compile: kick off a few materials per frame within `budgetMs` so showroom frames stay smooth,
      // letting ANGLE's worker threads link them off the main thread.
      let i = 0;
      const programs = new Set<Program>();
      while (i < units.length) {
        if (opts.stop?.()) return;
        const t0 = performance.now();
        do {
          const u = units[i++];
          if (!current(u)) continue;
          objs = [u.obj];
          try {
            compileNow();
            const p = props.get(u.material).currentProgram;
            if (p) programs.add(p);
          } catch (err) {
            console.warn("[gpu] a material failed to compile ahead (its first draw will)", err);
          }
        } while (i < units.length && performance.now() - t0 < budgetMs);
        opts.progress?.(i, units.length);
        if (i < units.length) await afterPaint();
      }
      if (opts.wait === false) return;
      while (programs.size > 0 && !opts.stop?.()) {
        for (const p of programs) if (p.isReady()) programs.delete(p);
        if (programs.size > 0) await new Promise((r) => setTimeout(r, 16));
      }
      return;
    }
    // Linked off the main thread: all at once, then waited for (as compileAsync does)
    objs = units.filter(current).map((u) => u.obj);
    compileNow();
    if (opts.wait === false) return;
    const programs = new Set<Program>();
    for (const u of units) {
      const p = props.get(u.material).currentProgram;
      if (p) programs.add(p);
    }
    while (programs.size > 0 && !opts.stop?.()) {
      for (const p of programs) if (p.isReady()) programs.delete(p);
      if (programs.size > 0) await new Promise((r) => setTimeout(r, 10));
    }
    opts.progress?.(units.length, units.length);
    return;
  }
  let i = 0;
  while (i < units.length) {
    if (opts.stop?.()) return;
    const t0 = performance.now();
    do {
      const u = units[i++];
      if (!current(u)) continue;
      objs = [u.obj];
      try {
        // compile() prepares every material of the object; the others come back from the cache at once
        compileNow();
        // Linked here and now, not at the first draw: the uniforms' lookup reads the link status
        props.get(u.material).currentProgram?.getUniforms();
      } catch (err) {
        console.warn("[gpu] a material failed to compile ahead (its first draw will)", err);
      }
    } while (i < units.length && performance.now() - t0 < budgetMs);
    opts.progress?.(i, units.length);
    if (i < units.length) await afterPaint();
  }
}

/**
 * Compiles every material under `scene` for `camera` as one view draws it: in frame-sized pieces without parallel
 * compile, in one go and waited for with it. Resolves once all are linked, or once stopped. A material that fails to
 * compile is left to the draw (three logs it there as it would anyway).
 */
export function compileView(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, opts: SlicedCompileOptions): Promise<void> {
  return compileUnits(renderer, scene, camera, opts, (_obj, material) => ({ material, key: material.uuid }));
}

/** three's shadow side for a material's side (WebGLShadowMap: a front face casts with its back) */
const SHADOW_SIDE: Record<number, THREE.Side> = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };

/**
 * The depth materials three's shadow maps (PCF, the sun's cascades and the spots) draw `scene`'s casters with, hidden
 * ones included, compiled as `camera`'s view would draw them (its lights, `target` bound). Stand-ins of three's own
 * (WebGLShadowMap.getDepthMaterial): a plain MeshDepthMaterial taking the caster's side (flipped), map, alpha map,
 * cut-off, displacement and clipping; a caster's own customDepthMaterial as it is. Kept for the session in `keep`, so
 * a program they made outlives them until three's own material takes it (a program goes when its last user does).
 */
export function compileShadowCasters(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts: SlicedCompileOptions,
  keep: Map<string, THREE.MeshDepthMaterial>
): Promise<void> {
  if (!renderer.shadowMap.enabled || renderer.shadowMap.type === THREE.VSMShadowMap) return Promise.resolve();
  return compileUnits(renderer, scene, camera, opts, (obj, m) => {
    if (!obj.castShadow || !m.visible || (obj as unknown as THREE.Sprite).isSprite) return null;
    const side = m.shadowSide ?? SHADOW_SIDE[m.side];
    const custom = (obj as THREE.Mesh).customDepthMaterial;
    if (custom) {
      custom.side = side;
      return { material: custom, key: `custom|${custom.uuid}|${side}` };
    }
    const sm = m as THREE.MeshStandardMaterial;
    const alphaTest = sm.alphaToCoverage ? 0.5 : sm.alphaTest;
    const clip = renderer.localClippingEnabled && sm.clipShadows && Array.isArray(sm.clippingPlanes) ? sm.clippingPlanes.length : 0;
    const disp = sm.displacementMap && sm.displacementScale !== 0 ? sm.displacementMap.channel : -1;
    const key = `depth|${side}|${sm.map ? sm.map.channel : -1}|${sm.alphaMap ? sm.alphaMap.channel : -1}|${alphaTest > 0}|${disp}|${clip}|${sm.wireframe}`;
    let depth = keep.get(key);
    if (!depth) {
      depth = new THREE.MeshDepthMaterial();
      depth.side = side;
      depth.map = sm.map ?? null;
      depth.alphaMap = sm.alphaMap ?? null;
      depth.alphaTest = alphaTest;
      depth.displacementMap = disp >= 0 ? sm.displacementMap : null;
      depth.displacementScale = sm.displacementScale ?? 1;
      depth.clipShadows = sm.clipShadows;
      depth.clippingPlanes = clip > 0 ? sm.clippingPlanes : null;
      depth.wireframe = sm.wireframe ?? false;
      keep.set(key, depth);
    }
    return { material: depth, key, standIn: true };
  }, true);
}
