import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NodeIO } from "@gltf-transform/core";

const root = path.resolve(import.meta.dirname, "..");
const specPath = path.join(root, "test/fixtures/diorama-hero.json");
const args = process.argv.slice(2);
const output = path.resolve(args.find(argument => argument !== "--preview") ?? path.join(root, ".runtime/diorama-hero"));
const blender = process.env.BLENDER_EXECUTABLE;
if (!blender) throw new Error("Set BLENDER_EXECUTABLE to the Blender 4.5 executable.");
const spec = JSON.parse(await readFile(specPath, "utf8"));
await mkdir(output, { recursive: true });
const staging = await mkdtemp(path.join(output, ".build-"));
try {
  const source = path.join(staging, "waystone.blend");
  const glb = path.join(staging, "waystone.glb");
  const { stdout } = await promisify(execFile)(blender, [
    "--background", "--factory-startup", "--python-exit-code", "1",
    "--python", path.join(root, "scripts/build-diorama-hero.py"), "--",
    "--spec", specPath, "--source", source, "--output", glb, "--exporter",
    path.join(root, ".runtime/preinstalled-plugin-sources/blender/skills/blender-assets/scripts/export_glb.py"),
  ], { timeout: 90_000 });
  const io = new NodeIO();
  const document = await io.read(glb);
  const rootNode = document.getRoot();
  let triangles = 0, aoMin = 1, aoMax = 0;
  const aoAccessors = new Set();
  const mins = [Infinity, Infinity, Infinity];
  const maxs = [-Infinity, -Infinity, -Infinity];
  for (const node of rootNode.listNodes()) {
    const primitives = node.getMesh()?.listPrimitives() ?? [];
    if (primitives.length && node.getWorldTranslation().some(value => Math.abs(value) > 0.0001))
      throw new Error("Hero pivot must remain at the world origin.");
    for (const primitive of primitives) {
      const vertices = primitive.getAttribute("POSITION");
      const colors = primitive.getAttribute("COLOR_0");
      if (!vertices || !colors || colors.getCount() !== vertices.getCount() || primitive.getMode() !== 4)
        throw new Error("Every triangle primitive must have a baked color for every exported vertex.");
      aoAccessors.add(colors);
      triangles += (primitive.getIndices()?.getCount() ?? vertices.getCount()) / 3;
      vertices.getMin([]).forEach((value, axis) => { mins[axis] = Math.min(mins[axis], value); });
      vertices.getMax([]).forEach((value, axis) => { maxs[axis] = Math.max(maxs[axis], value); });
      for (let index = 0; index < colors.getCount(); index++) {
        const [r, g, b] = colors.getElement(index, []);
        if (Math.max(r, g, b) - Math.min(r, g, b) > 0.015)
          throw new Error("COLOR_0 must contain grayscale AO.");
        aoMin = Math.min(aoMin, r);
        aoMax = Math.max(aoMax, r);
      }
    }
  }
  if (!triangles || triangles > spec.maxTriangles || aoMax - aoMin < spec.minAoContrast ||
    Math.abs(mins[1]) > 0.001 || Math.abs(maxs[1] - spec.heightMeters) > 0.02 ||
    [0, 2].some((axis, i) => Math.abs(maxs[axis] - mins[axis] - spec.footprintMeters[i]) > 0.03))
    throw new Error(`Hero geometry or AO outside contract: ${JSON.stringify({ triangles, aoMin, aoMax, mins, maxs })}`);
  const materials = rootNode.listMaterials();
  if (materials.length !== spec.materials.length) throw new Error("Unexpected material count.");
  for (const material of materials) {
    const entry = spec.materials.find(candidate => candidate.name === material.getName());
    if (!entry || Math.abs(material.getRoughnessFactor() - entry.roughness) > 0.001 ||
      Math.abs(material.getMetallicFactor() - entry.metallic) > 0.001)
      throw new Error(`Material outside contract: ${material.getName()}`);
    // Keep COLOR_0 grayscale while restoring the tint the Blender exporter omits.
    material.setBaseColorFactor([...entry.color, 1]);
  }
  // Preserve full-strength AO in the editable source and soften its contribution in the delivered GLB.
  for (const colors of aoAccessors) {
    for (let index = 0; index < colors.getCount(); index++) {
      const value = colors.getElement(index, []);
      for (let channel = 0; channel < 3; channel++)
        value[channel] = 1 - (1 - value[channel]) * spec.aoStrength;
      colors.setElement(index, value);
    }
  }
  await io.write(glb, document);
  const bytes = (await stat(glb)).size;
  if (bytes > spec.maxBytes) throw new Error(`Hero exceeds byte budget: ${bytes}`);
  const report = { asset: spec.id, blender: stdout.match(/Blender ([^\r\n]+)/)?.[1], triangles, bytes, aoMin, aoMax, aoStrength: spec.aoStrength, bounds: { mins, maxs }, materials: materials.map(material => material.getName()) };
  await copyFile(source, path.join(output, "waystone.blend"));
  await copyFile(glb, path.join(output, "waystone.glb"));
  await writeFile(path.join(output, "asset-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally {
  await rm(staging, { recursive: true, force: true });
}

if (args.includes("--preview")) {
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(root, "scripts/test-web-game-runtime.mjs"), "--hero-only",
  ], {
    env: { ...process.env, OHMYGAME_DIORAMA_HERO: path.join(output, "waystone.glb"), OHMYGAME_GAMEPLAY_REPORT: output },
    timeout: 60_000,
  });
  process.stdout.write(stdout);
}
