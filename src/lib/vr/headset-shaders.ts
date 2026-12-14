import type * as THREE from "three";

/**
 * The headset's own variants of the scene's shader programs, compiled in the background before the headset shows the
 * scene.
 *
 * The page draws every frame through the post-processing composer, into a linear half-float target, and the loading
 * screen compiles the programs for that. The headset is drawn straight into its eye buffers, so three needs another
 * variant of every material there (GT7 tone mapping and the sRGB output in the shader). Compiled in the first headset
 * frame, they held the page for seconds (36 programs, 3.5 s on an M4 Max in an emulated headset with the browser's
 * shader cache empty; longer under Windows' shader compiler), and a PC headset showed Chrome's "This page isn't
 * responding" instead of the circuit.
 *
 * Inside headset frames (where the eye buffers are the render target, so compile() picks the headset's variants) the
 * programs are handed to the GPU a few at a time and not waited for: with KHR_parallel_shader_compile the GPU process
 * compiles them off the page's thread, and each is polled until it is ready. Meanwhile the headset draws only the HUD's
 * panel, which says what is happening.
 *
 * Every poll is a round trip that waits for the GPU process to work through what was sent before it. Handed over all
 * at once, the first poll waited 0.3-1.4 s behind them, so only a few are in flight at a time, and each frame hands over
 * new ones only as those finish. Each one ready is put to its first use there and then (three's checks of the compile,
 * more round trips), not all in the first frame that draws the scene. Without the extension a program is ready at
 * once by three's account and its first use compiles it: a few a frame, as before but spread out.
 */

/** A program three is compiling: ready when the GPU process has finished it (KHR_parallel_shader_compile) */
export interface PendingProgram {
  isReady(): boolean;
  /** three's first use of a program: the compile's checks and its uniforms */
  getUniforms?(): unknown;
}

/** The longest the headset waits for the programs before it draws the scene anyway (what is left compiles as it shows) */
export const HEADSET_SHADERS_MAX_WAIT_MS = 45_000;
/** The page's time a headset frame spends handing programs over (ms); a frame hands over one object at least */
export const HANDOVER_BUDGET_MS = 4;
/**
 * Programs handed over and not ready yet, at most: enough to keep the GPU's compile threads busy, few enough that a
 * poll never waits behind many
 */
export const IN_FLIGHT = 4;

const drawable = (o: THREE.Object3D) =>
  (o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite;

const materialsOf = (o: THREE.Object3D): THREE.Material[] => {
  const m = (o as THREE.Mesh).material;
  return Array.isArray(m) ? m : m ? [m] : [];
};

/**
 * The objects to compile one at a time: the first drawn object of each material, in the scene's order (the one three's
 * own compile of the whole scene would build the material's program for). An object with a light under it is left to
 * the whole scene's compile at the end: compiled on its own, its lights would be counted twice.
 */
export function compileOrder(scene: THREE.Object3D): { objects: THREE.Object3D[]; lit: boolean } {
  const seen = new Set<THREE.Material>();
  const objects: THREE.Object3D[] = [];
  let lit = false;
  scene.traverse((o) => {
    if (!drawable(o)) return;
    const materials = materialsOf(o);
    if (materials.length === 0 || materials.every((m) => seen.has(m))) return;
    for (const m of materials) seen.add(m);
    let light = false;
    o.traverse((c) => {
      if ((c as THREE.Light).isLight) light = true;
    });
    if (light) lit = true;
    else objects.push(o);
  });
  return { objects, lit };
}

/** The programs three made for `materials` (each one's current program, right after the compile made it so) */
function programsOf(renderer: THREE.WebGLRenderer, materials: Iterable<THREE.Material>): PendingProgram[] {
  const programs: PendingProgram[] = [];
  for (const material of materials) {
    const program = (renderer.properties?.get?.(material) as { currentProgram?: Partial<PendingProgram> } | undefined)?.currentProgram;
    if (program && typeof program.isReady === "function") programs.push(program as PendingProgram);
  }
  return programs;
}

/**
 * The headset's programs for one scene, handed to the GPU a few at a time and waited for. step() runs once a headset
 * frame, before it draws, with the camera that will draw the scene (its layers decide the lights).
 */
export class HeadsetShaderPrep {
  private readonly objects: THREE.Object3D[];
  /** Objects with lights under them: compiled with the whole scene once the others are handed over */
  private readonly lit: boolean;
  private next = 0;
  private litDone = false;
  private readonly seen = new Set<PendingProgram>();
  private inFlight: PendingProgram[] = [];
  private ready = 0;
  private startedAtMs: number | null = null;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly maxWaitMs = HEADSET_SHADERS_MAX_WAIT_MS
  ) {
    ({ objects: this.objects, lit: this.lit } = compileOrder(scene));
  }

  /** This frame's share; true once every program is ready (or the wait has run out) */
  step(camera: THREE.Camera, nowMs: number, budgetMs = HANDOVER_BUDGET_MS): boolean {
    this.startedAtMs ??= nowMs;
    const t0 = performance.now();
    this.inFlight = this.inFlight.filter((program) => {
      if (!program.isReady()) return true;
      program.getUniforms?.();
      this.ready++;
      return false;
    });
    let handed = false;
    while (this.inFlight.length < IN_FLIGHT && (!handed || performance.now() - t0 < budgetMs)) {
      let materials: Iterable<THREE.Material>;
      // An object's materials with the scene's lights, fog and environment; then those under a light, with the whole
      // scene (three finds the others' programs made already)
      if (this.next < this.objects.length) materials = this.renderer.compile(this.objects[this.next++], camera, this.scene);
      else if (this.lit && !this.litDone) {
        this.litDone = true;
        materials = this.renderer.compile(this.scene, camera);
      } else break;
      handed = true;
      for (const program of programsOf(this.renderer, materials)) {
        if (this.seen.has(program)) continue;
        this.seen.add(program);
        this.inFlight.push(program);
      }
    }
    const allHanded = this.next >= this.objects.length && (!this.lit || this.litDone);
    return (allHanded && this.inFlight.length === 0) || nowMs - this.startedAtMs >= this.maxWaitMs;
  }

  /**
   * For the panel: the objects whose programs are handed over, of all of them (many share programs; the in-flight
   * window holds the hand-over back to the GPU's pace)
   */
  get progress(): { done: number; total: number } {
    const lit = this.lit ? 1 : 0;
    return { done: this.next + (this.litDone ? 1 : 0), total: this.objects.length + lit };
  }

  /** For the log: the programs made and ready */
  get programs(): { made: number; ready: number } {
    return { made: this.seen.size, ready: this.ready };
  }
}
