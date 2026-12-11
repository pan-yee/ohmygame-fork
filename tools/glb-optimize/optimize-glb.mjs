#!/usr/bin/env node
// Standalone GLB optimizer for browser games. Reads GLB files (including ones already compressed
// with EXT_meshopt_compression), removes waste, optionally simplifies to a triangle budget, and
// writes meshopt-compressed GLBs. It never overwrites the input unless --in-place is passed.
//
//   node optimize-glb.mjs <file-or-folder> [more...] [--out <dir>] [--max-tris <n>] [--in-place]
//
// Report columns: size and triangles before/after, plus skins and animation clips, which must not change.
import fs from "node:fs";
import path from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, quantize, simplify, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";

function parseArgs(argv) {
  const inputs = [];
  let out;
  let maxTris;
  let inPlace = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") out = argv[++i];
    else if (arg === "--max-tris") maxTris = Number(argv[++i]);
    else if (arg === "--in-place") inPlace = true;
    else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}`);
    else inputs.push(arg);
  }
  if (!inputs.length) throw new Error("Usage: node optimize-glb.mjs <file-or-folder> [--out <dir>] [--max-tris <n>] [--in-place]");
  if (maxTris !== undefined && (!Number.isFinite(maxTris) || maxTris < 100)) throw new Error("--max-tris must be a number of at least 100");
  return { inputs, out, maxTris, inPlace };
}

function listGlbs(input) {
  const stat = fs.statSync(input);
  if (stat.isFile()) return [input];
  return fs
    .readdirSync(input)
    .filter((name) => name.toLowerCase().endsWith(".glb"))
    .map((name) => path.join(input, name));
}

function countTriangles(document) {
  let triangles = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMode() !== 4) continue;
      const indices = primitive.getIndices();
      const position = primitive.getAttribute("POSITION");
      triangles += indices ? indices.getCount() / 3 : position ? position.getCount() / 3 : 0;
    }
  }
  return Math.round(triangles);
}

function shape(document) {
  const root = document.getRoot();
  return {
    skins: root.listSkins().length,
    clips: root.listAnimations().map((animation) => animation.getName()).sort().join(","),
  };
}

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });

const { inputs, out, maxTris, inPlace } = parseArgs(process.argv.slice(2));
const files = inputs.flatMap(listGlbs);
if (!files.length) throw new Error("No .glb files found");
const outDir = out ? path.resolve(out) : undefined;
if (outDir) fs.mkdirSync(outDir, { recursive: true });

const rows = [];
let failed = false;
for (const file of files) {
  const sizeBefore = fs.statSync(file).size;
  const document = await io.read(file);
  const trisBefore = countTriangles(document);
  const before = shape(document);

  const steps = [dedup(), prune(), weld(), quantize()];
  if (maxTris && trisBefore > maxTris) {
    steps.push(simplify({ simplifier: MeshoptSimplifier, ratio: maxTris / trisBefore, error: 0.01 }));
  }
  steps.push(meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  await document.transform(...steps);

  const trisAfter = countTriangles(document);
  const after = shape(document);
  const target = inPlace ? file : path.join(outDir ?? path.dirname(file), inPlace || outDir ? path.basename(file) : `${path.basename(file, ".glb")}.opt.glb`);
  await io.write(target, document);
  const sizeAfter = fs.statSync(target).size;

  // The rig and clips are the expensive part of a character; refuse to call a result good if they changed.
  const intact = before.skins === after.skins && before.clips === after.clips;
  if (!intact) failed = true;
  rows.push({
    file: path.basename(file),
    MB_before: +(sizeBefore / 1048576).toFixed(2),
    MB_after: +(sizeAfter / 1048576).toFixed(2),
    tris_before: trisBefore,
    tris_after: trisAfter,
    skins: after.skins,
    clips: after.clips || "-",
    rig_and_clips_intact: intact,
  });
}
console.table(rows);
if (failed) {
  console.error("A rig or animation clip changed; do not use these outputs.");
  process.exit(1);
}
