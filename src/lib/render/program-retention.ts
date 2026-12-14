import type * as THREE from "three";

/**
 * WebGL: keeps the shader programs a session has linked after the last material using them goes, so a car swapped out
 * and back (its materials disposed with it) or a circuit part rebuilt links nothing again. three deletes a program once
 * no material holds it; on Windows (ANGLE over D3D11) each link is a shader compile, tens of ms on the main thread.
 *
 * Each program three lists (`renderer.info.programs`, the same array its program cache keeps) gets one extra use,
 * once, so its count never reaches zero. Up to `max` programs: past that new ones come and go as before (three keeps a
 * private map of them too, so a kept program is never let go here). They go with the context at the session's end.
 */
export function retainWebGLPrograms(renderer: THREE.WebGLRenderer, max = 512): { tick(): void; release(): void } {
  const kept = new Set<{ usedTimes: number }>();
  let count = 0;
  let seenLength = -1;
  return {
    tick() {
      const programs = renderer.info.programs as unknown as Array<{ usedTimes: number }> | null;
      if (!programs || count >= max) return;
      // A new program is pushed at the end; one let go is swapped out from the end: either changes the length, or
      // the last entry (a release and a link in the same frame)
      const last = programs[programs.length - 1];
      if (programs.length === seenLength && (last === undefined || kept.has(last))) return;
      seenLength = programs.length;
      for (const p of programs) {
        if (kept.has(p)) continue;
        kept.add(p);
        p.usedTimes++;
        if (++count >= max) return;
      }
    },
    release() {
      for (const p of kept) {
        if (p.usedTimes > 0) p.usedTimes--;
      }
      kept.clear();
      count = 0;
      seenLength = -1;
    },
  };
}
