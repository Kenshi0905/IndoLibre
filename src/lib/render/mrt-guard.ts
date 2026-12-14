/**
 * WebGPU: a draw into a render target while the renderer holds an MRT none of whose outputs that target has. three
 * r187 keys each material's build on the bound MRT and keeps only the outputs the target names (MRTNode.setup), so
 * such a build writes a fragment output struct with no members ("struct OutputType" validation errors, and nothing
 * drawn). It happens when an MRT is left bound across a draw that doesn't own it (an off-screen pass drawn while the
 * scene pass's outputs are bound, or a precompile finishing late). The guard draws those with no MRT, as they would be
 * drawn on their own, and says once per scene which draw it was.
 */

interface MrtLike {
  has(name: string): boolean;
  outputNodes?: Record<string, unknown>;
}

interface GuardedRenderer {
  render(scene: unknown, camera: unknown): unknown;
  getMRT(): MrtLike | null;
  setMRT(mrt: MrtLike | null): void;
  getRenderTarget(): { textures?: { name: string }[] } | null;
}

const reported = new Set<string>();

/** What the scene draws, for the report: its name, or its first few materials' names */
function describe(scene: unknown): string {
  const s = scene as { name?: string; traverse?: (fn: (o: { material?: unknown; name?: string }) => void) => void } | null;
  if (s?.name) return s.name;
  const names: string[] = [];
  s?.traverse?.((o) => {
    if (names.length >= 4 || !o.material) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      const n = (m as { name?: string; type?: string }).name || (m as { type?: string }).type;
      if (n && names.length < 4 && !names.includes(n)) names.push(n);
    }
  });
  return names.length ? names.join(", ") : "an unnamed scene";
}

export function installMrtGuard(renderer: unknown): void {
  const r = renderer as GuardedRenderer;
  if (typeof r.getMRT !== "function" || typeof r.setMRT !== "function") return;
  const render = r.render.bind(r);
  r.render = (scene: unknown, camera: unknown) => {
    const mrt = r.getMRT();
    const textures = mrt ? r.getRenderTarget()?.textures : undefined;
    if (!mrt || !textures || textures.some((t) => mrt.has(t.name))) return render(scene, camera);
    const what = describe(scene);
    if (!reported.has(what)) {
      reported.add(what);
      const outputs = Object.keys(mrt.outputNodes ?? {}).join(", ");
      console.warn(`[gpu] a draw of ${what} into a target without the bound MRT's outputs (${outputs}): drawn without them`);
    }
    r.setMRT(null);
    try {
      return render(scene, camera);
    } finally {
      r.setMRT(mrt);
    }
  };
}

/**
 * Watches the fragment programs the WebGPU backend creates for one whose output struct has no members (the
 * "struct OutputType" validation errors) and names its material once, with the target and MRT bound as it was built:
 * a route the guard above does not cover (a material's own MRT, a precompile) still says where it came from.
 */
export function watchEmptyOutputs(renderer: unknown): void {
  const r = renderer as GuardedRenderer & { backend?: { createProgram?(stage: { code?: string; stage?: string; name?: string }): unknown } };
  const backend = r.backend;
  if (!backend?.createProgram) return;
  const create = backend.createProgram.bind(backend);
  const named = new Set<string>();
  backend.createProgram = (stage) => {
    if (stage.stage === "fragment" && stage.code) {
      const body = /struct OutputType\s*\{([^}]*)\}/.exec(stage.code)?.[1];
      const name = stage.name || "an unnamed material";
      if (body !== undefined && !body.includes("@location") && !named.has(name)) {
        named.add(name);
        const target = r.getRenderTarget()?.textures?.map((t) => t.name || "''").join(", ") ?? "the canvas";
        const mrt = r.getMRT();
        console.warn(`[gpu] ${name}: a fragment shader with no outputs (target: ${target}; MRT: ${mrt ? Object.keys(mrt.outputNodes ?? {}).join(", ") : "none"})`);
      }
    }
    return create(stage);
  };
}
