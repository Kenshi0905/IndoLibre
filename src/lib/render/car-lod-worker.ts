/**
 * Dedicated Web Worker running meshoptimizer's WASM edge-collapse simplifier off the main thread so opponent car LOD1
 * index buffers are built with 0 ms frame blocking.
 */
import { MeshoptSimplifier } from "meshoptimizer/simplifier";

export interface CarLodJob {
  id: number;
  positions: Float32Array;
  indices: Uint32Array;
  targetIndexCount: number;
  targetError: number;
  /** Share of the triangles the result must cut, else null (default 0.15) */
  minCut?: number;
  /** meshoptimizer's simplifier flags (the far level collapses across seams and drops small parts) */
  flags?: ("Prune" | "Permissive")[];
  /**
   * Weld first: vertices within this grid (m) become one (each index points at its group's first vertex, so the
   * positions stay as sent), and the triangles the weld collapses go
   */
  weld?: number;
}

/** `indices` rewritten to one vertex per `grid`-sized cell of position, collapsed triangles dropped */
function weldIndices(positions: Float32Array, indices: Uint32Array, grid: number): Uint32Array {
  const canon = new Int32Array(positions.length / 3).fill(-1);
  const cells = new Map<number, number>();
  const out = new Uint32Array(indices.length);
  let n = 0;
  const at = (v: number): number => {
    let c = canon[v];
    if (c >= 0) return c;
    // A key exact in a double: 17 bits a coordinate on the grid (+-6.5 m at 0.1 mm)
    const key =
      ((Math.round(positions[v * 3] / grid) + 65536) * 131072 + (Math.round(positions[v * 3 + 1] / grid) + 65536)) * 131072 +
      (Math.round(positions[v * 3 + 2] / grid) + 65536);
    c = cells.get(key) ?? v;
    if (c === v) cells.set(key, v);
    canon[v] = c;
    return c;
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = at(indices[i]), b = at(indices[i + 1]), c = at(indices[i + 2]);
    if (a === b || b === c || a === c) continue;
    out[n++] = a;
    out[n++] = b;
    out[n++] = c;
  }
  return out.slice(0, n);
}

export interface CarLodResult {
  id: number;
  /** Compacted index array (Uint16Array when max index fits in 16 bits, else Uint32Array), or null if no meaningful gain */
  indices: Uint16Array | Uint32Array | null;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<CarLodJob>) => void) | null;
  postMessage(message: CarLodResult, transfer?: Transferable[]): void;
};

let readyPromise: Promise<void> | null = null;

workerScope.onmessage = async (ev: MessageEvent<CarLodJob>) => {
  const { id, positions, targetError, minCut = 0.15, flags = [], weld } = ev.data;
  const indices = weld ? weldIndices(positions, ev.data.indices, weld) : ev.data.indices;
  const targetIndexCount = Math.min(ev.data.targetIndexCount, indices.length);
  try {
    if (!MeshoptSimplifier.supported) {
      workerScope.postMessage({ id, indices: null });
      return;
    }
    readyPromise ??= MeshoptSimplifier.ready;
    await readyPromise;

    const [simplified] = MeshoptSimplifier.simplify(indices, positions, 3, targetIndexCount, targetError, flags);
    // Skip storing LOD1 when simplification did not cut at least 15% of triangles
    if (!simplified || simplified.length === 0 || simplified.length >= indices.length * (1 - minCut)) {
      workerScope.postMessage({ id, indices: null });
      return;
    }

    let maxIdx = 0;
    for (let i = 0; i < simplified.length; i++) {
      if (simplified[i] > maxIdx) maxIdx = simplified[i];
    }
    const out = maxIdx <= 65535 ? new Uint16Array(simplified) : new Uint32Array(simplified);
    workerScope.postMessage({ id, indices: out }, [out.buffer]);
  } catch {
    workerScope.postMessage({ id, indices: null });
  }
};
