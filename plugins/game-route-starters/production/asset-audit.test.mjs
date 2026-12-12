import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { Document, NodeIO } from "@gltf-transform/core";
import sharp from "sharp";
import { auditAssets, spriteFootprint } from "./asset-audit.mjs";

async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "route-art-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("HTML, invisible art and a sprite padded below its actual base do not satisfy art review", async (t) => {
  const dir = await workspace(t);
  const frame = { x: 0, y: 0, width: 8, height: 8, pivot: [0.5, 1] };
  const data = Buffer.alloc(8 * 8 * 4);
  const files = { "atlas.webp": "sha", "atlas.json": "sha", "index.html": "sha" };
  const audit = () => auditAssets(dir, files, { pipeline: "2.5d" }, { assets: ["atlas.webp"] });
  await assert.rejects(
    auditAssets(dir, { "index.html": "sha" }, { pipeline: "2d" }, { assets: ["index.html"] }),
    /visible art/,
  );
  assert.throws(() => spriteFootprint(data, 8, 8, "empty"), /Transparent/);
  data.fill(255, 8 * 4, 8 * 4 * 3);
  await sharp(data, { raw: { width: 8, height: 8, channels: 4 } })
    .webp({ lossless: true })
    .toFile(path.join(dir, "atlas.webp"));
  const save = () => writeFile(path.join(dir, "atlas.json"), JSON.stringify({ padded: frame }));
  await save();
  await assert.rejects(audit(), /below visible base/);
  frame.pivot = [0.5, 0.25];
  frame.projection = { version: 1, azimuth: 45, elevation: 35, pixelsPerMetre: 192, pivot: frame.pivot };
  await save();
  assert.equal((await audit()).images[0].atlas.pixelsPerMetre, 192);
  frame.pivot = [0.5, 1];
  await save();
  await assert.rejects(audit(), /Inconsistent projected/);
});

test("PNG packing preserves alpha, computes the visible foot and extrudes the sampling gutter", async (t) => {
  const dir = await workspace(t);
  const art = path.join(dir, "art-src", "sprites");
  await mkdir(art, { recursive: true });
  const input = Buffer.alloc(8 * 8 * 4);
  input.fill(255, 0, 4 * 8 * 4);
  await sharp(input, { raw: { width: 8, height: 8, channels: 4 } })
    .png()
    .toFile(path.join(art, "hero.png"));
  execFileSync(process.execPath, [path.join(import.meta.dirname, "assets.mjs"), dir], { windowsHide: true });
  const output = path.join(dir, "assets", "processed");
  const { hero } = JSON.parse(await readFile(path.join(output, "atlas.json"), "utf8"));
  assert.deepEqual(hero.pivot, [0.5, 0.5]);
  const { data, info } = await sharp(await readFile(path.join(output, "atlas.webp")))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 12);
  assert.equal(data[3], 255);
  assert.equal(data.at(-1), 0);
  const report = await auditAssets(
    output,
    { "atlas.webp": "sha", "atlas.json": "sha" },
    { pipeline: "2d" },
    { assets: ["atlas.webp"] },
  );
  assert.equal(report.images[0].atlas.frames, 1);
});

function fixture() {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const attr = (type, data, ArrayType = Float32Array) =>
    doc.createAccessor().setBuffer(buffer).setType(type).setArray(new ArrayType(data));
  const material = doc.createMaterial().setRoughnessFactor(0.84).setMetallicFactor(0);
  const primitive = doc
    .createPrimitive()
    .setMaterial(material)
    .setAttribute("POSITION", attr("VEC3", [0, 0, 0, 1, 0, 0, 0, 1, 0]))
    .setAttribute("NORMAL", attr("VEC3", [0, 0, 1, 0, 0, 1, 0, 0, 1]))
    .setAttribute("COLOR_0", attr("VEC3", [1, 1, 1, 0.4, 0.4, 0.4, 1, 1, 1]));
  const node = doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive));
  const scene = doc.createScene().addChild(node);
  return { doc, primitive, attr, node, scene, material };
}

function check(dir, doc) {
  const name = "sample.glb";
  return async (spec = {}, budgets = {}) => {
    await new NodeIO().write(path.join(dir, name), doc);
    return auditAssets(
      dir,
      { [name]: "sha" },
      { pipeline: "3d", budgets },
      { assets: [name], models: { [name]: spec } },
    );
  };
}

test("GLB matte AO, textured UVs, memory and scene instance budgets", async (t) => {
  const dir = await workspace(t);
  const { doc, primitive, attr, material } = fixture();
  const audit = check(dir, doc);
  const report = await audit({ instances: 3 });
  assert.equal(report.estimates.triangles, 3);
  assert.equal(report.estimates.drawCalls, 3);
  await assert.rejects(audit({ role: "hero" }), /structural detail/);
  await assert.rejects(audit({ instances: 3 }, { drawCalls: 2 }), /drawCalls/);
  await assert.rejects(audit({ instances: 3 }, { sceneTriangles: 2 }), /triangles/);
  material.setRoughnessFactor(0.5);
  await assert.rejects(audit(), /matte PBR/);
  material.setRoughnessFactor(0.8);
  primitive.setAttribute("COLOR_0", attr("VEC3", Array(9).fill(1)));
  await assert.rejects(audit(), /Flat COLOR_0/);
  primitive.setAttribute("COLOR_0", null).setAttribute("TEXCOORD_0", attr("VEC2", [0, 0, 1, 0, 0, 1]));
  await assert.rejects(audit(), /per-vertex/);
  const image = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#677644" } })
    .png()
    .toBuffer();
  material.setBaseColorTexture(doc.createTexture().setMimeType("image/png").setImage(image));
  assert.deepEqual((await audit()).models[0].materials, ["texture"]);
  await assert.rejects(audit({ role: "hero" }), /1024px/);
  primitive.setAttribute("TEXCOORD_0", attr("VEC2", Array(6).fill(0)));
  await assert.rejects(audit(), /Collapsed/);
  primitive.setAttribute("TEXCOORD_0", attr("VEC2", [0, 0, 1, 0, 0, 1]));
  await assert.rejects(audit({}, { textureMB: 0.0001 }), /textureBytes/);
});

test("rigged models need actual moving joint keys and the contracted clips", async (t) => {
  const dir = await workspace(t);
  const { doc, primitive, attr, node, scene } = fixture();
  const audit = check(dir, doc);
  const joint = doc.createNode("root");
  scene.addChild(joint);
  node.setSkin(doc.createSkin().addJoint(joint));
  primitive
    .setAttribute("JOINTS_0", attr("VEC4", Array(12).fill(0), Uint16Array))
    .setAttribute("WEIGHTS_0", attr("VEC4", [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]));
  const sampler = doc
    .createAnimationSampler()
    .setInput(attr("SCALAR", [0, 1]))
    .setOutput(attr("VEC3", [0, 0, 0, 0, 0, 0]));
  const channel = doc
    .createAnimationChannel()
    .setTargetNode(joint)
    .setTargetPath("translation")
    .setSampler(sampler);
  doc.createAnimation("run").addSampler(sampler).addChannel(channel);
  await assert.rejects(audit(), /no animated joints/);
  sampler.setOutput(attr("VEC3", [0, 0, 0, 0, 0, 1]));
  await assert.rejects(audit({ requiredClips: ["idle"] }), /Missing required/);
  assert.deepEqual((await audit({ requiredClips: ["run"] })).models[0].clips, ["run"]);
});
