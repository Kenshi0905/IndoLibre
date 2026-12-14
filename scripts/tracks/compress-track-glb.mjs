/**
 * Meshopt-compresses circuit GLBs in place (EXT_meshopt_compression + KHR_mesh_quantization).
 *
 *   node scripts/tracks/compress-track-glb.mjs public/tracks/monaco/monaco.glb [more.glb ...]
 *   node scripts/tracks/compress-track-glb.mjs --all          # every circuit in public/tracks/index.json
 *
 * The visual scan is quantized (16-bit positions, 8-bit normals, 14-bit UVs). The physics meshes
 * (Track_Collider_* / Track_Surface_*, nodes with `collider` / `hidden` / `keepShape` / `surface` extras, and visual
 * barriers named in sibling track_data.json) keep their float positions, TEXCOORD_0 (the kerb ripple's u) and node
 * transforms, and the script re-reads its output and fails unless every triangle's winding, positions and TEXCOORD_0
 * are unchanged. Their normals and tangents are quantized and filtered like the scan's: physics never reads them
 * (TrackColliderQuery works its normals out from the positions).
 * Already compressed files are skipped. The browser decodes with three's MeshoptDecoder (src/lib/gltf-loader.ts),
 * the Node scripts with scripts/lib/glb-geometry.ts. scripts/tracks/port_ac_track.py runs it on every GLB it writes;
 * run it yourself on one built with --no-compress or by scripts/tracks/build_track.py.
 * RISE Motordrome's GLB is compressed by its own build (scripts/tracks/rwanda-official/post.mjs) and skipped here as
 * already compressed. Its scenery/foliage.glb is left raw: it is mostly EXT_mesh_gpu_instancing transforms and
 * textures, and comes out bigger.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeIO, PropertyType } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { prune, quantize, reorder } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import {
  collectPhysicsMeshes,
  collectPhysicsTriangles,
  comparePhysicsTriangles,
  loadBarrierNames,
} from "./physics-nodes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PHYSICS_PREFIX = "_PHYSICS_";
const PHYSICS_ATTRIBUTES = ["POSITION", "TEXCOORD_0"];

function trackFiles(args) {
  if (!args.includes("--all")) return args;
  const index = JSON.parse(readFileSync(path.join(ROOT, "public/tracks/index.json"), "utf8"));
  return index.map((t) => path.join(ROOT, "public/tracks", t.id, `${t.id}.glb`)).filter((f) => existsSync(f));
}

function isMeshoptCompressed(file) {
  const buf = readFileSync(file);
  const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8"));
  return (json.extensionsUsed ?? []).includes("EXT_meshopt_compression");
}

const files = trackFiles(process.argv.slice(2));
if (files.length === 0) {
  console.error("usage: node scripts/tracks/compress-track-glb.mjs <file.glb ...> | --all");
  process.exit(1);
}

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
// glTF-Transform logs every UV set it leaves as float (tiling UVs outside [0, 1]); keep the output readable
const quiet = { debug() {}, info() {}, warn() {}, error: console.error };

let before = 0;
let after = 0;
for (const file of files) {
  const size0 = statSync(file).size;
  if (isMeshoptCompressed(file)) {
    console.log(`${path.basename(file)}: already compressed (${(size0 / 1e6).toFixed(1)} MB)`);
    continue;
  }
  const barrierNames = loadBarrierNames(file);
  const doc = await io.read(file);
  doc.setLogger(quiet);
  const reference = collectPhysicsTriangles(doc, barrierNames);

  // Clone and park physics attributes under _PHYSICS_* so quantize() skips them and never mutates shared accessors
  const physics = collectPhysicsMeshes(doc, barrierNames);
  const savedNodes = new Map();
  for (const mesh of physics) {
    savedNodes.set(mesh, new Map(mesh.listParents().filter((p) => p.propertyType === PropertyType.NODE).map((n) => [n, n.getMatrix()])));
    for (const prim of mesh.listPrimitives()) {
      for (const sem of PHYSICS_ATTRIBUTES) {
        const acc = prim.getAttribute(sem);
        if (acc) prim.setAttribute(`${PHYSICS_PREFIX}${sem}`, acc.clone());
      }
    }
  }

  await doc.transform(
    reorder({ encoder: MeshoptEncoder, target: "size" }),
    quantize({
      pattern: /^(?!_PHYSICS_)/,
      quantizePosition: 16,
      quantizeNormal: 8,
      quantizeTexcoord: 14,
      quantizeColor: 8,
      quantizeGeneric: 12,
    })
  );

  // Restore parked float attributes and undo any dequantization transform on the physics nodes
  for (const mesh of physics) {
    for (const prim of mesh.listPrimitives()) {
      for (const sem of PHYSICS_ATTRIBUTES) {
        const parked = prim.getAttribute(`${PHYSICS_PREFIX}${sem}`);
        if (parked) {
          prim.setAttribute(sem, parked);
          prim.setAttribute(`${PHYSICS_PREFIX}${sem}`, null);
        }
      }
    }
    const saved = savedNodes.get(mesh);
    for (const node of mesh.listParents().filter((p) => p.propertyType === PropertyType.NODE)) {
      if (saved.has(node)) {
        node.setMatrix(saved.get(node));
      } else {
        // quantize() moved the mesh onto a new unnamed child; hang it back on its original node
        const parent = node.getParentNode();
        if (parent) {
          parent.setMesh(mesh);
          if (saved.has(parent)) parent.setMatrix(saved.get(parent));
        }
        node.dispose();
      }
    }
  }
  await doc.transform(prune({ propertyTypes: [PropertyType.ACCESSOR], keepAttributes: true, keepIndices: true }));

  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const glb = await io.writeBinary(doc);

  const check = await io.readBinary(glb);
  const diff = comparePhysicsTriangles(reference, collectPhysicsTriangles(check, barrierNames));
  if (!diff.ok) {
    console.error(`${path.basename(file)}: physics geometry changed (${diff.reason}); file left untouched`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(file, glb);
  const size1 = statSync(file).size;
  before += size0;
  after += size1;
  console.log(`${path.basename(file)}: ${(size0 / 1e6).toFixed(1)} MB -> ${(size1 / 1e6).toFixed(1)} MB (${reference.size} physics and kept-shape primitives bit-exact)`);
}
if (before > 0) console.log(`total: ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
