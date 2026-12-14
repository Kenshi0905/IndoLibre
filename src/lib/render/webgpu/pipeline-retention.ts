/**
 * Keeps the renderer's pipelines and shader modules after their last user lets go of them, so the next material,
 * post chain or session that wants the same shaders and state finds them built.
 *
 * three releases a pipeline (and its shader modules) the moment no render object uses it. The game lets go of whole
 * sets often and asks for the same ones again soon after: the post chain is rebuilt when the sky's stage changes (the
 * weather, the time of day), a car swap and back swaps their materials, a new circuit's session builds the same
 * materials again. Each time every pipeline was made anew, and on Windows a pipeline is WGSL -> HLSL -> DXC, tens of ms
 * each (seconds per switch). Kept here, a switch back to something seen this page makes nothing new.
 *
 * Pipelines nobody uses are kept up to `maxIdle`, the least recently released going first; a shader module goes once
 * no kept pipeline holds it (a pipeline's cache key names its modules' ids, so a module must outlive its pipelines).
 * This patches two private methods of three's Pipelines (r187); a three upgrade must check they still exist and are
 * called as below (`_releasePipeline` before `_releaseProgram`, each once its count reaches zero), and the node
 * manager's `_createNodeBuilderState` (stableFunctionNames).
 */

interface ProgramLike {
  usedTimes: number;
}

interface PipelineLike {
  usedTimes: number;
  isComputePipeline?: boolean;
  vertexProgram?: ProgramLike;
  fragmentProgram?: ProgramLike;
  computeProgram?: ProgramLike;
}

interface PipelinesLike {
  _releasePipeline(pipeline: PipelineLike): void;
  _releaseProgram(program: ProgramLike): void;
  caches: Map<string, PipelineLike>;
}

export interface PipelineRetention {
  /** Pipelines kept with no user now */
  readonly idle: number;
  /** Lets every kept pipeline go now (those still unused), as three would have */
  flush(): void;
}

interface NodeBuilderStateLike {
  vertexShader: string | null;
  fragmentShader: string | null;
  computeShader: string | null;
}

/**
 * The same node graph built twice must give the same shader text, or nothing kept above is ever found again. three's
 * TSL names a function declared with the short layout form (`Fn(...).setLayout({ a: "vec3" })`) `fn<n>` from one global
 * counter, so every node that declares its functions when it is built (three's SSR and god-ray nodes, rebuilt with each
 * post chain) emits new names, and new text, each time. Within each shader those names are numbered again in the order
 * they first appear (`lcfn0`, `lcfn1`, ...): one shader's renaming is one-to-one, so its code means what it meant.
 */
export function stableFunctionNames(code: string): string;
export function stableFunctionNames(code: string | null): string | null;
export function stableFunctionNames(code: string | null): string | null {
  if (!code || !/\bfn\d+\b/.test(code)) return code;
  const names = new Map<string, string>();
  return code.replace(/\bfn\d+\b/g, (name) => {
    let stable = names.get(name);
    if (stable === undefined) names.set(name, (stable = `lcfn${names.size}`));
    return stable;
  });
}

function stabiliseBuilds(renderer: unknown): void {
  const nodes = (renderer as { _nodes?: { _createNodeBuilderState?: (builder: unknown) => NodeBuilderStateLike } })._nodes;
  const create = nodes?._createNodeBuilderState;
  if (!nodes || typeof create !== "function") return;
  nodes._createNodeBuilderState = (builder: unknown) => {
    const state = create.call(nodes, builder);
    state.vertexShader = stableFunctionNames(state.vertexShader);
    state.fragmentShader = stableFunctionNames(state.fragmentShader);
    state.computeShader = stableFunctionNames(state.computeShader);
    return state;
  };
}

/** About a session's worth of pipelines and a few post chains' (Monaco Ultra uses ~220 at once, ~350 made at load) */
export const DEFAULT_MAX_IDLE = 640;

const retained = new WeakMap<object, PipelineRetention>();

export function retainPipelines(renderer: unknown, maxIdle = DEFAULT_MAX_IDLE): PipelineRetention | null {
  const pipelines = (renderer as { _pipelines?: PipelinesLike })._pipelines;
  if (!pipelines || typeof pipelines._releasePipeline !== "function" || typeof pipelines._releaseProgram !== "function") {
    console.warn("[gpu] pipelines can't be kept on this three version: every switch builds its pipelines again");
    return null;
  }
  const done = retained.get(pipelines);
  if (done) return done;
  stabiliseBuilds(renderer);
  const releasePipeline = pipelines._releasePipeline.bind(pipelines);
  const releaseProgram = pipelines._releaseProgram.bind(pipelines);
  /** Kept pipelines in the order they were let go (a Set iterates in insertion order) */
  const idle = new Set<PipelineLike>();
  /** How many kept pipelines hold each shader module */
  const holders = new Map<ProgramLike, number>();
  const programsOf = (p: PipelineLike): ProgramLike[] =>
    (p.isComputePipeline ? [p.computeProgram] : [p.vertexProgram, p.fragmentProgram]).filter((x): x is ProgramLike => x !== undefined);

  const evict = (p: PipelineLike) => {
    idle.delete(p);
    const programs = programsOf(p);
    for (const prog of programs) {
      const n = (holders.get(prog) ?? 1) - 1;
      if (n > 0) holders.set(prog, n);
      else holders.delete(prog);
    }
    // Picked up again since it was let go (three found it in its cache): it stays, in use
    if (p.usedTimes > 0) return;
    releasePipeline(p);
    for (const prog of programs) if (prog.usedTimes === 0 && !holders.has(prog)) releaseProgram(prog);
  };

  pipelines._releasePipeline = (p: PipelineLike) => {
    if (idle.has(p)) {
      // Let go again after a reuse: the most recent now
      idle.delete(p);
      idle.add(p);
    } else {
      idle.add(p);
      for (const prog of programsOf(p)) holders.set(prog, (holders.get(prog) ?? 0) + 1);
    }
    while (idle.size > maxIdle) evict(idle.values().next().value as PipelineLike);
  };
  pipelines._releaseProgram = (prog: ProgramLike) => {
    if (!holders.has(prog)) releaseProgram(prog);
  };

  const retention: PipelineRetention = {
    get idle() {
      let n = 0;
      for (const p of idle) if (p.usedTimes === 0) n++;
      return n;
    },
    flush() {
      for (const p of [...idle]) evict(p);
    },
  };
  retained.set(pipelines, retention);
  return retention;
}
