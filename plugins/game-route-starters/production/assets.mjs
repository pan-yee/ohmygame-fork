import { execFileSync } from "node:child_process";
import { mkdir, readdir, writeFile, lstat, readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { spriteFootprint } from "./asset-audit.mjs";

const root = path.resolve(process.argv[2] || ".");
const folder = path.join(root, "art-src");
const output = path.join(root, "assets", "processed");
await mkdir(output, { recursive: true });
for (const sub of ["assets", "assets/processed"])
  if (!(await lstat(path.join(root, sub))).isDirectory()) throw Error("Expected local output folders.");
async function entries(sub, ext) {
  const src = path.join(folder, sub);
  const items = await readdir(src, { withFileTypes: true }).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  return items
    .filter((item) => item.isFile() && item.name.toLowerCase().endsWith(ext))
    .map((item) => path.join(src, item.name))
    .sort();
}

const sprites = await entries("sprites", ".png");
const projection = new Map();
const density = process.argv.indexOf("--pixels-per-metre");
const pixelsPerMetre = density < 0 ? 192 : Number(process.argv[density + 1]);
if (!Number.isInteger(pixelsPerMetre) || pixelsPerMetre < 1 || pixelsPerMetre > 4092)
  throw Error("Choose --pixels-per-metre in the range 1 to 4092.");
for (const file of await entries("static", ".glb")) {
  const blender =
    process.env.BLENDER_EXECUTABLE ||
    (process.platform === "win32"
      ? "C:/Program Files/Blender Foundation/Blender 4.5/blender.exe"
      : "blender");
  const iso = process.argv.includes("--iso");
  execFileSync(
    blender,
    [
      "-b",
      "--factory-startup",
      "--disable-autoexec",
      "--python-exit-code",
      "1",
      "--python",
      path.join(import.meta.dirname, "props.py"),
      "--",
      file,
      output,
      ...(iso ? ["--sprite", "--pixels-per-metre", String(pixelsPerMetre)] : []),
    ],
    { windowsHide: true, timeout: 240000, stdio: "inherit" },
  );
  if (iso) {
    const base = path.join(output, path.parse(file).name);
    const image = base + ".png";
    projection.set(image, JSON.parse(await readFile(base + ".projection.json", "utf8")));
    sprites.push(image);
  }
}
if (sprites.length) {
  const frames = Object.create(null),
    images = [];
  let x = 2,
    y = 2,
    row = 0,
    w = 0;
  for (const source of sprites) {
    const name = path.parse(source).name;
    if (frames[name]) throw Error("Duplicate sprite " + name);
    const { data, info } = await sharp(source, { limitInputPixels: 4092 ** 2 })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (process.argv.includes("--chroma-green")) {
      for (let i = 0; i < data.length; i += 4)
        if (data[i + 1] > 200 && data[i] < 65 && data[i + 2] < 65) data[i + 3] = 0;
    }
    const { width, height } = info;
    if (x + width + 2 > 4096) {
      x = 2;
      y += row + 4;
      row = 0;
    }
    if (width > 4092 || y + height + 2 > 4096) throw Error("Split oversized atlas into smaller sets.");
    const { bounds, pivot } = spriteFootprint(data, width, height, name);
    const camera = projection.get(source);
    frames[name] = { x, y, width, height, bounds, pivot: camera?.pivot ?? pivot, projection: camera };
    // Keep neighbouring tiles out of bilinear samples at either edge.
    const input = await sharp(data, { raw: { width, height, channels: 4 } })
      .extend({ top: 2, right: 2, bottom: 2, left: 2, extendWith: "copy" })
      .png()
      .toBuffer();
    images.push({ input, left: x - 2, top: y - 2 });
    x += width + 4;
    w = Math.max(w, x - 2);
    row = Math.max(row, height);
  }
  await sharp({ create: { width: w, height: y + row + 2, channels: 4, background: "#00000000" } })
    .composite(images)
    .webp({ lossless: true })
    .toFile(path.join(output, "atlas.webp"));
  await writeFile(path.join(output, "atlas.json"), JSON.stringify(frames, null, 2));
}
console.log("Processed " + sprites.length + " sprites in " + output);
