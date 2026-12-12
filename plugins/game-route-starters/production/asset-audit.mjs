import { readFile } from "node:fs/promises";
import path from "node:path";
import { NodeIO, getBounds } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import sharp from "sharp";

const imageFile = /\.(?:png|webp|avif|gif|jpe?g|svg)$/i;

// Alpha bounds are a fallback for hand-painted layers. A rendered prop instead
// uses its projected world origin, which can lie *inside* its visible base.
export function spriteFootprint(data, width, height, name, stride = width) {
  let maxAlpha = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) maxAlpha = Math.max(maxAlpha, data[4 * (y * stride + x) + 3]);
  if (!maxAlpha) throw Error("Transparent sprite " + name);
  let left = width,
    right = 0,
    top = height,
    bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[4 * (y * stride + x) + 3] <= maxAlpha / 2) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  return {
    bounds: { left, top, right, bottom },
    pivot: [(left + right) / (2 * width), bottom / height],
  };
}

async function checkAtlas(dir, image, bytes, width, height) {
  const frames = JSON.parse(await readFile(path.join(dir, image.replace(/\.webp$/i, ".json")), "utf8"));
  const data = await sharp(bytes).toColourspace("srgb").ensureAlpha().raw().toBuffer();
  const entries = Object.entries(frames);
  if (!entries.length) throw Error("Empty asset atlas");
  let density;
  for (const [name, frame] of entries) {
    const { x, y, width: w, height: h, pivot, projection } = frame;
    if (
      ![x, y, w, h].every(Number.isInteger) ||
      x < 0 ||
      y < 0 ||
      w < 1 ||
      h < 1 ||
      x + w > width ||
      y + h > height ||
      !Array.isArray(pivot) ||
      pivot.length !== 2 ||
      !pivot.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
    )
      throw Error("Invalid sprite rectangle or pivot " + name);
    const { bounds } = spriteFootprint(data.subarray(4 * (y * width + x)), w, h, name, width);
    if (projection) {
      density ??= projection.pixelsPerMetre;
      if (
        projection.version !== 1 ||
        !Number.isFinite(density) ||
        density <= 0 ||
        projection.pixelsPerMetre !== density ||
        projection.azimuth !== 45 ||
        projection.elevation !== 35 ||
        !pivot.every((v, i) => v === projection.pivot?.[i])
      )
        throw Error("Inconsistent projected scale or origin " + name);
    } else if (pivot[1] * h > bounds.bottom + Math.max(2, h * 0.02)) {
      throw Error("Sprite pivot below visible base " + name + ". Rebuild the atlas.");
    }
  }
  return { frames: entries.length, pixelsPerMetre: density };
}

// Conservative RGBA8 + full mip chain, regardless of download compression.
const memory = (width, height) => Math.ceil((width * height * 4 * 4) / 3);

async function checkImage(dir, name, files) {
  // A path-backed libvips cache can keep the temporary snapshot open on Windows.
  const bytes = await readFile(path.join(dir, name));
  const image = sharp(bytes, { limitInputPixels: 4096 ** 2 });
  const { width, height } = await image.metadata();
  if (!width || !height || Math.max(width, height) > 4096) throw Error("Image budget exceeded " + name);
  const sample = await image
    .resize(128, 128, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  let visible = false,
    varied = false;
  for (let i = 0; i < sample.length; i += 4) {
    if (sample[i + 3]) visible = true;
    if (sample.readUInt32LE(i) !== sample.readUInt32LE(0)) varied = true;
  }
  const atlas =
    /(?:^|\/)atlas\.webp$/i.test(name) && Object.hasOwn(files, name.replace(/\.webp$/i, ".json"))
      ? await checkAtlas(dir, name, bytes, width, height)
      : undefined;
  return { name, width, height, visible: visible && varied, atlas, textureBytes: memory(width, height) };
}

function hasMotion(channel) {
  const sampler = channel.getSampler();
  const time = sampler?.getInput(),
    keys = sampler?.getOutput();
  if (!time || !keys || time.getCount() < 2 || !channel.getTargetNode()) return false;
  const cubic = sampler.getInterpolation() === "CUBICSPLINE";
  const stride = cubic ? 3 : 1;
  if (keys.getCount() !== time.getCount() * stride) return false;
  const at = (i) => keys.getElement(i * stride + (cubic ? 1 : 0), []);
  const start = at(0);
  let changed = false;
  for (let i = 1; i < time.getCount(); i++) {
    if (!(time.getScalar(i) > time.getScalar(i - 1))) return false;
    if (at(i).some((value, j) => Math.abs(value - start[j]) > 1e-6)) changed = true;
  }
  return changed;
}

function materialType(primitive, range, hero) {
  const material = primitive.getMaterial();
  if (!material) throw Error("Missing PBR material");
  const texture = material.getBaseColorTexture();
  if (texture) {
    const uv = primitive.getAttribute("TEXCOORD_" + material.getBaseColorTextureInfo().getTexCoord());
    if (!texture.getImage()?.length || !uv || uv.getCount() !== primitive.getAttribute("POSITION").getCount())
      throw Error("Missing base color image or UVs");
    if (hero && Math.max(...(texture.getSize() ?? [0])) < 1024)
      throw Error("Use a 1024px base-color texture for hero assets");
    const lower = uv.getMin([]),
      upper = uv.getMax([]);
    if (lower.some((v, i) => !(upper[i] > v))) throw Error("Collapsed base color UVs");
    return "texture";
  }
  const roughness = material.getRoughnessFactor(),
    metallic = material.getMetallicFactor();
  if (
    roughness < 0.7799 ||
    roughness > 0.9001 ||
    (metallic !== 0 && (metallic < 0.5499 || metallic > 0.7501))
  )
    throw Error("Use matte PBR roughness 0.78–0.90 and metallic 0 or 0.55–0.75");
  const color = primitive.getAttribute("COLOR_0");
  if (!color || color.getCount() !== primitive.getAttribute("POSITION").getCount())
    throw Error("Provide per-vertex COLOR_0 AO or a textured UV material");
  const element = [];
  for (let i = 0; i < color.getCount(); i++) {
    const [r, g, b] = color.getElement(i, element);
    if (!(Math.max(r, g, b) - Math.min(r, g, b) <= 0.015 && Math.min(r, g, b) >= 0 && Math.max(r, g, b) <= 1))
      throw Error("COLOR_0 must hold grayscale AO");
    range.min = Math.min(range.min, r);
    range.max = Math.max(range.max, r);
  }
  return "vertexAO";
}

async function checkModel(file, spec) {
  const binary = await readFile(file);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  if (binary.includes("EXT_meshopt_compression")) {
    // The source checkout supplies Three's decoder. Do not make uncompressed
    // assets or 2D routes depend on a desktop install having Three.
    const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
    await MeshoptDecoder.ready;
    io.registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  }
  const root = (await io.readBinary(binary)).getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw Error("No default scene");
  const range = { min: 1, max: 0 };
  const methods = new Set(),
    joints = new Set();
  let triangles = 0,
    draws = 0,
    textureBytes = 0;
  const instances = spec.instances ?? 1;
  if (!Number.isSafeInteger(instances) || instances < 1) throw Error("Invalid instance count");
  const limits = { prop: 5000, background: 8000, hero: 30000 };
  const limit = Object.hasOwn(limits, spec.role) ? limits[spec.role] : 50000;
  scene.traverse((node) => {
    const skin = node.getSkin();
    for (const joint of skin?.listJoints() ?? []) joints.add(joint);
    for (const p of node.getMesh()?.listPrimitives() ?? []) {
      const vertices = p.getAttribute("POSITION")?.getCount();
      const indices = p.getIndices();
      const count = indices?.getCount() ?? vertices;
      if (
        !vertices ||
        p.getMode() !== 4 ||
        !count ||
        count % 3 ||
        p.getAttribute("NORMAL")?.getCount() !== vertices
      )
        throw Error("Expected triangle geometry with normals");
      if (indices && indices.getArray().some((i) => i >= vertices)) throw Error("Invalid vertex index");
      if (
        skin &&
        (!skin.listJoints().length ||
          p.getAttribute("JOINTS_0")?.getCount() !== vertices ||
          p.getAttribute("WEIGHTS_0")?.getCount() !== vertices)
      )
        throw Error("Missing skin weights or joints");
      triangles += count / 3;
      draws++;
      if (triangles > limit) throw Error("Triangle budget exceeded (" + limit + ")");
      methods.add(materialType(p, range, spec.role === "hero"));
    }
  });
  if (!triangles) throw Error("Empty geometry");
  if (spec.role === "hero" && draws === 1 && triangles <= 12)
    throw Error("A hero needs structural detail beyond a primitive block");
  if (methods.has("vertexAO") && range.max - range.min < 0.02) throw Error("Flat COLOR_0, bake vertex AO");
  const bounds = getBounds(scene);
  if (!bounds.max.every((v, i) => Number.isFinite(v - bounds.min[i]))) throw Error("Invalid geometry bounds");
  const clips = root
    .listAnimations()
    .filter((clip) =>
      clip
        .listChannels()
        .some((channel) => (!joints.size || joints.has(channel.getTargetNode())) && hasMotion(channel)),
    )
    .map((clip) => clip.getName());
  if (joints.size && !clips.length) throw Error("Rig has no animated joints");
  if (
    spec.requiredClips !== undefined &&
    (!Array.isArray(spec.requiredClips) || !spec.requiredClips.every((clip) => clips.includes(clip)))
  )
    throw Error("Missing required moving animation clips");
  for (const texture of root.listTextures()) {
    const size = texture.getSize();
    if (!size || !size.every((v) => Number.isInteger(v) && v > 0 && v <= 4096))
      throw Error("Missing texture or excessive dimensions");
    textureBytes += memory(...size);
  }
  return {
    triangles,
    draws,
    instances,
    textureBytes,
    bounds,
    materials: [...methods],
    ao: methods.has("vertexAO") ? range : undefined,
    joints: joints.size,
    clips,
  };
}

// Validate the offline snapshot, never the author's originals. These are
// inventory estimates; runtime draw/LOD measurements remain a separate gate.
export async function auditAssets(dir, files, blueprint, plan) {
  if (
    !Array.isArray(plan.assets) ||
    !plan.assets.length ||
    plan.assets.some((name) => typeof name !== "string" || !Object.hasOwn(files, name))
  )
    throw Error("Asset inventory must list real dist files");
  const names = Object.keys(files);
  const images = [],
    models = [];
  const estimates = { triangles: 0, drawCalls: 0, textureBytes: 0 };
  for (const name of Object.keys(plan.models ?? {})) {
    if (!Object.hasOwn(files, name) || !/\.glb$/i.test(name)) throw Error("Missing planned GLB " + name);
  }
  for (const name of names) {
    if (/\.glb$/i.test(name)) {
      try {
        const model = await checkModel(path.join(dir, name), plan.models?.[name] ?? {});
        models.push({ name, ...model });
        estimates.triangles += model.instances * model.triangles;
        estimates.drawCalls += model.instances * model.draws;
        estimates.textureBytes += model.textureBytes;
      } catch (error) {
        throw Error("GLB " + name + " - " + error.message, { cause: error });
      }
    } else if (imageFile.test(name)) {
      const image = await checkImage(dir, name, files);
      images.push(image);
      estimates.textureBytes += image.textureBytes;
    }
  }
  if (
    !images.some((i) => i.visible && plan.assets.includes(i.name)) &&
    !(blueprint.pipeline !== "2d" && models.some((m) => plan.assets.includes(m.name)))
  )
    throw Error("List a visible art asset in plan.assets. HTML and blank images do not count.");
  const budgets = blueprint.budgets ?? {};
  const limits = {
    triangles: budgets.sceneTriangles ?? 250000,
    drawCalls: budgets.drawCalls ?? 300,
    textureBytes: (budgets.textureMB ?? 128) * 1024 * 1024,
  };
  for (const [key, limit] of Object.entries(limits)) {
    if (!Number.isFinite(limit) || limit <= 0 || estimates[key] > limit)
      throw Error("Asset budget " + key + " exceeded or invalid: " + estimates[key] + " / " + limit);
  }
  return { version: 1, images, models, estimates, limits };
}
