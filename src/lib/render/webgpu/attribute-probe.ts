import * as THREE from "three/webgpu";

/*
 * `?profile` only: when a shader reads a vertex attribute its geometry lacks (three warns 'AttributeNode: Vertex
 * attribute "uv" not found on geometry.' and reads zero), says which object and material, once each: three's own
 * warning names neither. The owner's Ultra sessions at RISE (Windows) log it several times; on a Mac it doesn't
 * happen (15 cars, the rungs off, a night race, an autopilot lap), so the next log names the culprit.
 */

if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile")) {
  type Builder = { hasGeometryAttribute(n: string): boolean; object?: THREE.Object3D | null; material?: THREE.Material | null; geometry?: THREE.BufferGeometry | null };
  const proto = (THREE as unknown as { AttributeNode: { prototype: { generate(b: unknown): unknown; getAttributeName(b: unknown): string } } }).AttributeNode
    .prototype;
  // One parameter, as AttributeNode's own: three generates a node once per build only when its `generate` takes no
  // `output` (Node.build reads the function's length); with two, every read of an attribute made a varying of its own
  // and the tyres' shader went past WebGPU's 16 vertex outputs
  const own = proto.generate;
  const seen = new Set<string>();
  proto.generate = function (builder: unknown) {
    const b = builder as Builder;
    const name = this.getAttributeName(builder);
    if (!b.hasGeometryAttribute(name)) {
      const path: string[] = [];
      for (let o = b.object; o && path.length < 6; o = o.parent) path.push(o.name || o.type);
      const key = `${name}|${path.join("<")}|${b.material?.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        console.warn(
          `[gpu] attribute "${name}" missing: ${path.join(" < ")}; material "${b.material?.name ?? ""}" (${b.material?.type}); its attributes: ${Object.keys(b.geometry?.attributes ?? {}).join(", ")}`
        );
      }
    }
    return own.call(this, builder);
  };
}
