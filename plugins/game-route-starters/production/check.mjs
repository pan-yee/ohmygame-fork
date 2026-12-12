import { readFile, writeFile, readdir, lstat, mkdtemp, mkdir, rename, rm, cp } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { ZipFile } from "yazl";
import electron from "electron";
import ffmpeg from "ffmpeg-static";
import { checkFirstLevel } from "../../../src/daemon/first-level-review.ts";

const root = path.resolve(process.argv[2] || ".");
const temp = await mkdtemp(path.join(tmpdir(), "route-play-"));
const source = path.join(temp, "dist");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (file) => JSON.parse(await readFile(path.join(root, file), "utf8"));
const save = async (file, value) => {
  const target = path.join(root, file);
  const stage = target + "." + randomUUID();
  await writeFile(stage, JSON.stringify(value, null, 2), { flag: "wx" });
  await rename(stage, target);
};
const files = Object.create(null);
let bytes = 0;
const archive = new ZipFile();
async function collect(dir, prefix = "") {
  if (!(await lstat(dir)).isDirectory()) throw Error("Expected a local dist directory");
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name),
      rel = prefix + item.name;
    if (item.name.startsWith(".") || /\.(pem|key|env|map)$/i.test(item.name))
      throw Error("Remove private or source files from dist");
    if (item.isDirectory()) {
      await collect(file, rel + "/");
      continue;
    }
    if (!item.isFile()) throw Error("No links in dist");
    bytes += (await lstat(file)).size;
    if (bytes > 30 * 1024 * 1024) throw Error("30 MiB build budget exceeded");
    const data = await readFile(file);
    files[rel] = sha(data);
    await mkdir(path.dirname(path.join(source, rel)), { recursive: true });
    await writeFile(path.join(source, rel), data);
    archive.addBuffer(data, rel, { mtime: new Date("2025-01-01T00:00:00Z") });
  }
}

const feedback = [
  [/frame budget/i, "profile-frame-time"],
  [/blank frame/i, "check-camera-and-loading"],
  [/expect|assert|state|input/i, "verify-gameplay-state"],
  [/GLB|asset|budget/i, "audit-asset-budget"],
  [/visualChecks|detail/i, "complete-visual-review"],
];
async function verify(lessons) {
  const bp = await json("design/level-blueprint.json"),
    plan = await json("design/playtest.json");
  if (bp.levels?.length !== 1 || bp.levels[0] !== "level-01")
    throw Error("Only level-01 may enter first review");
  const extra = {
    "2d": ["spriteReadability", "inputAndScaling", "audioAndFeedback"],
    "2.5d": ["projectionAndPicking", "depthAndOcclusion", "elevationAndCollision", "audioAndFeedback"],
    "3d": ["cameraCollision", "lighting", "materials", "audioAndFeedback"],
  }[bp.pipeline];
  const checks = ["artDirection", "graybox", "assets", "lookDevelopment", ...extra];
  for (const key of checks)
    if (typeof plan.visualChecks?.[key] !== "string" || plan.visualChecks[key].trim().length < 8)
      throw Error("Record observed results in visualChecks." + key);
  if (!Array.isArray(plan.cases) || plan.cases.length < 3 || plan.cases.length > 30)
    throw Error("Supply 3–30 real-input cases with state assertions");
  if (!plan.cases.some((c) => c.detail === true)) throw Error("Mark a real detail view case with detail=true");
  await collect(path.join(root, "dist"));
  if (!files["index.html"]) throw Error("Missing dist/index.html");
  if (!Array.isArray(plan.assets) || !plan.assets.length || plan.assets.some((file) => !files[file]))
    throw Error("Inventory must list actual files in dist");
  for (const f of Object.keys(files).filter((f) => /\.glb$/i.test(f))) {
    const glb = await readFile(path.join(source, f));
    if (glb.toString("ascii", 0, 4) !== "glTF") throw Error("Invalid GLB " + f);
    const meta = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    const parts = meta.meshes.flatMap((m) => m.primitives);
    const tris = parts.reduce((n, p) => n + meta.accessors[p.indices ?? p.attributes.POSITION].count / 3, 0);
    if (
      tris > 50000 ||
      !parts.every(
        (p) => p.material != null && (p.attributes.COLOR_0 != null || p.attributes.TEXCOORD_0 != null),
      )
    )
      throw Error("Check triangle budget, material and AO or UVs for " + f);
  }
  const pack = path.join(temp, "level-01.zip");
  archive.end();
  await pipeline(archive.outputStream, createWriteStream(pack));
  await writeFile(path.join(temp, "cases.json"), JSON.stringify(plan.cases));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  execFileSync(electron, [path.join(import.meta.dirname, "play.cjs"), temp], {
    timeout: 95000,
    windowsHide: true,
    env,
    stdio: "inherit",
  });
  const failure = await readFile(path.join(temp, "failure.txt"), "utf8").catch(() => null);
  if (failure) throw Error(failure);
  const views = JSON.parse(await readFile(path.join(temp, "results.json"), "utf8"));
  execFileSync(
    ffmpeg,
    [
      "-loglevel",
      "error",
      "-framerate",
      "4",
      "-i",
      path.join(temp, "frame-%03d.png"),
      "-pix_fmt",
      "yuv420p",
      path.join(temp, "gameplay.mp4"),
    ],
    { windowsHide: true, timeout: 30000 },
  );
  const evidence = {
    overview: "review/overview.png",
    closeup: "review/closeup.png",
    gameplay: "review/gameplay.mp4",
    assetReport: "review/assets.json",
    performanceReport: "review/performance.json",
    playtestReport: "review/playtest.json",
    viewportComparison: "review/phone.png",
    spatialReport: "review/spatial.json",
  };
  for (const name of ["level-01.zip", "overview.png", "closeup.png", "phone.png", "gameplay.mp4"]) {
    const target = path.join(root, "review", name);
    const stage = target + "." + randomUUID();
    await cp(path.join(temp, name), stage, { errorOnExist: true, force: false });
    await rename(stage, target);
  }
  const build = sha(await readFile(pack));
  await save(evidence.assetReport, { bytes, assets: plan.assets, visualChecks: plan.visualChecks });
  const inputs = {};
  for (const name of ["design/level-blueprint.json", "design/playtest.json", "data/level-01.json"])
    inputs[name] = sha(await readFile(path.join(root, name)));
  await save(evidence.performanceReport, { build, views, files, inputs, lessons });
  await save(evidence.playtestReport, { cases: plan.cases, views });
  await save(evidence.spatialReport, { observations: plan.visualChecks, viewports: views.map((v) => v.width) });
  await save("design/first-level-review.json", {
    schemaVersion: 1,
    buildArtifact: "review/level-01.zip",
    buildId: build.slice(0, 16),
    sliceId: "level-01",
    pipeline: bp.pipeline,
    target: { engine: bp.engine, renderer: bp.rendering, device: "Desktop and phone viewport emulation" },
    checks: Object.fromEntries(
      [...checks, "performance", "gameplay", "packagedBuild"].map((k) => [k, "passed"]),
    ),
    blockers: [],
    evidence,
  });
  console.log(await checkFirstLevel(root));
}

try {
  await mkdir(path.join(root, "review"), { recursive: true });
  for (const d of ["design", "review"])
    if (!(await lstat(path.join(root, d))).isDirectory()) throw Error("Expected real directories");
  const state = await json("review/status.json").catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return { attempt: 0 };
  });
  const reset = process.argv.includes("--reset");
  if (!reset && (!Number.isInteger(state.attempt) || state.attempt < 0)) throw Error("Invalid attempt counter");
  const attempt = reset ? 1 : state.attempt + 1;
  const lessons = new Set(reset ? [] : (state.lessons ?? []));
  if (attempt > 4) throw Error("Initial check and three repairs exhausted. Review the blocker before --reset.");
  await save("review/status.json", { phase: "testing", attempt, lessons: [...lessons] });
  try {
    await verify([...lessons]);
    await save("review/status.json", { phase: "review", attempt: 0 });
  } catch (error) {
    const reason = await readFile(path.join(temp, "failure.txt"), "utf8").catch(() => String(error.message));
    lessons.add(feedback.find(([pattern]) => pattern.test(reason))?.[1] ?? "inspect-build");
    await save("review/status.json", {
      phase: attempt >= 4 ? "blocked" : "repair",
      attempt,
      lessons: [...lessons],
      reason: reason.slice(0, 1200),
    });
    throw error;
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
