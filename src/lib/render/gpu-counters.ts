/**
 * `?profile`: counts of the GPU programs the page has made, so a switch (a circuit, a car, the weather, a preset) can be
 * measured by what it compiles as well as by its milliseconds. Shader compiles cost far more on some machines than on
 * the one measuring (WebGPU on Windows goes WGSL -> HLSL -> DXC), so the counts carry over where the times don't.
 *
 * WebGPU: render and compute pipelines and shader modules, counted on the device; render pipelines also split by how
 * they were made: asynchronously (a precompile, `compileAsync`) or synchronously (on the draw path, where the frame
 * waits for it). WebGL: linked programs and compiled shaders, counted on the context. Read as `window.__lcGpuCounts`.
 *
 * `?profile-links` (WebGL): each program link is also timed, waiting for it right away (so it changes when the work
 * happens: for finding the slowest programs, not for frame times). Read as `window.__lcLinkTimes`, one entry per link
 * with the program, so a harness can name it from `renderer.info.programs`.
 */
export interface GpuCounts {
  renderPipelines: number;
  /** Of `renderPipelines`: made on the draw path (the frame waits) */
  renderPipelinesSync: number;
  /** Of `renderPipelines`: made by a precompile */
  renderPipelinesAsync: number;
  computePipelines: number;
  shaderModules: number;
  glPrograms: number;
  glShaders: number;
  /** Devices and WebGL contexts counted (a new renderer per session shows as one more) */
  devices: number;
  contexts: number;
}

/** One timed WebGL link (`?profile-links`) */
export interface LinkTime {
  program: WebGLProgram;
  /** The compile and link, waited for at once (ms) */
  ms: number;
  /** The shaders' source lengths (characters) */
  vertexChars: number;
  fragmentChars: number;
  /** performance.now() at the link */
  at: number;
}

function params(): URLSearchParams | null {
  return typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
}

function counts(): GpuCounts | null {
  if (!params()?.has("profile")) return null;
  const w = window as unknown as { __lcGpuCounts?: GpuCounts };
  return (w.__lcGpuCounts ??= {
    renderPipelines: 0,
    renderPipelinesSync: 0,
    renderPipelinesAsync: 0,
    computePipelines: 0,
    shaderModules: 0,
    glPrograms: 0,
    glShaders: 0,
    devices: 0,
    contexts: 0,
  });
}

const counted = new WeakSet<object>();

function wrap<T extends object>(target: T, name: string, bump: () => void): void {
  const original = (target as Record<string, unknown>)[name];
  if (typeof original !== "function") return;
  (target as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
    bump();
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
}

/** Counts what `device` makes from now on (`?profile` only; once per device) */
export function countDevice(device: GPUDevice | undefined | null): void {
  const c = counts();
  if (!c || !device || counted.has(device)) return;
  counted.add(device);
  c.devices++;
  wrap(device, "createRenderPipeline", () => {
    c.renderPipelines++;
    c.renderPipelinesSync++;
  });
  wrap(device, "createRenderPipelineAsync", () => {
    c.renderPipelines++;
    c.renderPipelinesAsync++;
  });
  wrap(device, "createComputePipeline", () => c.computePipelines++);
  wrap(device, "createComputePipelineAsync", () => c.computePipelines++);
  wrap(device, "createShaderModule", () => c.shaderModules++);
}

/** Times each link on `gl`, waiting for it at once (`?profile-links`) */
function timeLinks(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
  const w = window as unknown as { __lcLinkTimes?: LinkTime[] };
  const times = (w.__lcLinkTimes ??= []);
  const link = gl.linkProgram.bind(gl);
  gl.linkProgram = (program: WebGLProgram) => {
    const t0 = performance.now();
    link(program);
    // Asking for the status waits for the compile and the link (KHR_parallel_shader_compile or not)
    gl.getProgramParameter(program, gl.LINK_STATUS);
    const ms = performance.now() - t0;
    let vertexChars = 0;
    let fragmentChars = 0;
    for (const s of gl.getAttachedShaders(program) ?? []) {
      const n = gl.getShaderSource(s)?.length ?? 0;
      if (gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.VERTEX_SHADER) vertexChars = n;
      else fragmentChars = n;
    }
    times.push({ program, ms, vertexChars, fragmentChars, at: t0 });
    if (times.length > 4000) times.splice(0, 1000);
  };
}

/** Counts the programs `gl` links from now on (`?profile` only; once per context) */
export function countContext(gl: WebGLRenderingContext | WebGL2RenderingContext | undefined | null): void {
  const c = counts();
  if (!c || !gl || counted.has(gl)) return;
  counted.add(gl);
  c.contexts++;
  if (params()?.has("profile-links")) timeLinks(gl);
  wrap(gl, "linkProgram", () => c.glPrograms++);
  wrap(gl, "compileShader", () => c.glShaders++);
}

/**
 * Whether three should check each WebGL program for compile and link errors on its first use: three's default is yes,
 * which costs a few synchronous round trips to the GPU process per program (the info logs and the link status), each
 * waiting for that program's compile. Only in development or with `?debug-shaders`; a broken shader then still draws
 * nothing, it is just not reported with its log.
 */
export function checkShaderErrorsWanted(): boolean {
  return process.env.NODE_ENV !== "production" || Boolean(params()?.has("debug-shaders"));
}
