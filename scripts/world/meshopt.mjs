// Lossless encoder for scripts/world/glb.py's tightly packed buffer layout.
// No decimation, position quantization, or index rotation at shared tile seams.
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { MeshoptEncoder, MeshoptDecoder } from "meshoptimizer";

const extension = "EXT_meshopt_compression";
const pad = (size) => (4 - (size % 4)) % 4;
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);

function encode(bytes) {
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString("utf8", 20, jsonEnd));
  if (doc.extensionsUsed?.includes(extension)) return bytes;
  if (doc.asset.generator !== "IndoLibre" || doc.buffers?.length !== 1) {
    throw new Error("Expected a nonempty IndoLibre GLB");
  }
  const raw = bytes.subarray(jsonEnd + 8);
  const compressed = [];
  let size = 0;
  const byView = new Map(doc.accessors.map((a) => [a.bufferView, a]));
  const triangleViews = new Set(doc.meshes.flatMap((mesh) => mesh.primitives)
    .filter((p) => (p.mode ?? 4) === 4)
    .map((p) => doc.accessors[p.indices].bufferView));
  for (const [i, view] of doc.bufferViews.entries()) {
    const payload = raw.subarray(view.byteOffset, view.byteOffset + view.byteLength);
    let encoded = payload;
    if (byView.has(i)) {
      // INDICES preserves even the first vertex of each triangle and supports LINES.
      let mode = view.target === 34963 ? "INDICES" : "ATTRIBUTES";
      const { count } = byView.get(i);
      const byteStride = payload.length / count;
      encoded = MeshoptEncoder.encodeGltfBuffer(payload, count, byteStride, mode);
      const decoded = Buffer.alloc(payload.length);
      // Extruded unshared quads often compress to one byte per triangle.
      // Reject the optional codec when it rotates even one triangle.
      if (triangleViews.has(i)) {
        const tris = MeshoptEncoder.encodeGltfBuffer(payload, count, byteStride, "TRIANGLES");
        if (tris.length < encoded.length) {
          MeshoptDecoder.decodeGltfBuffer(decoded, count, byteStride, tris, "TRIANGLES", "NONE");
          if (decoded.equals(payload)) {
            encoded = tris;
            mode = "TRIANGLES";
          }
        }
      }
      MeshoptDecoder.decodeGltfBuffer(decoded, count, byteStride, encoded, mode, "NONE");
      if (!decoded.equals(payload)) throw new Error("meshopt round-trip changed view " + i);
      view.buffer = 1;
      view.extensions = {
        [extension]: { buffer: 0, byteOffset: size, byteLength: encoded.length, byteStride, count, mode },
      };
    } else {
      // Embedded PNGs remain accessible in the actual GLB buffer.
      view.byteOffset = size;
    }
    compressed.push(encoded, Buffer.alloc(pad(encoded.length)));
    size += encoded.length + pad(encoded.length);
  }
  doc.extensionsUsed = doc.extensionsRequired = [extension];
  doc.buffers = [
    { byteLength: size },
    { byteLength: doc.buffers[0].byteLength, extensions: { [extension]: { fallback: true } } },
  ];
  const json = Buffer.from(JSON.stringify(doc));
  const jsonSize = json.length + pad(json.length);
  const header = Buffer.alloc(20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + jsonSize + size, 8);
  header.writeUInt32LE(jsonSize, 12);
  header.write("JSON", 16);
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(size);
  chunk.write("BIN", 4);
  return Buffer.concat([header, json, Buffer.alloc(pad(json.length), 32), chunk, ...compressed]);
}

const [source, destination = source] = process.argv.slice(2);
if (!source) throw new Error("Usage: node scripts/world/meshopt.mjs source.glb [output.glb] | --batch < files.json");
const pairs = source === "--batch"
  ? JSON.parse(readFileSync(0, "utf8")).map((path) => [path, path])
  : [[source, destination]];
for (const [input, output] of pairs) {
  const temp = output + "." + process.pid + ".tmp";
  writeFileSync(temp, encode(readFileSync(input)));
  renameSync(temp, output);
}
