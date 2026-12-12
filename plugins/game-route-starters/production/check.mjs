import {
  readFile,
  writeFile,
  readdir,
  lstat,
  mkdtemp,
  mkdir,
  rename,
  rm,
  cp,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { ZipFile } from "yazl";
import electron from "electron";
import { auditAssets } from "./asset-audit.mjs";
import { assertGameplay } from "./gameplay-contract.mjs";
import { productionPlan } from "../../../src/daemon/production-plan.ts";
import ffmpeg from "ffmpeg-static";
import { checkFirstLevel } from "../../../src/daemon/first-level-review.ts";

const root = path.resolve(process.argv[2] || ".");
const temp = await mkdtemp(path.join(tmpdir(), "route-play-"));
const source = path.join(temp, "dist");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (file) =>
  JSON.parse(await readFile(path.join(root, file), "utf8"));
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
  if (!(await lstat(dir)).isDirectory())
    throw Error("Expected a local dist directory");
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name),
      rel = prefix + item.name;
    if (
      /^(?:\.|design$|review$|starter$|node_modules$|art-src$)/i.test(
        item.name,
      ) ||
      /\.(pem|key|env|map|zip)$/i.test(item.name)
    )
      throw Error("Remove private or source files from dist");
    if (item.name === "AGENTS.md" || item.name === "package.json")
      throw Error("Keep source and dependency manifests outside dist");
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
  [/frame budget|frame time/i, "profile-frame-time"],
  [/blank frame/i, "check-camera-and-loading"],
  [/expect|assert|state|input|gameplay/i, "verify-gameplay-state"],
  [/GLB|asset|budget/i, "audit-asset-budget"],
  [/visualChecks|detail|blockers/i, "complete-visual-review"],
];
async function verify(lessons, fixes) {
  const { bp, plan, checks, levels, inputs, base } = await productionPlan(root);
  for (const id of levels) {
    assertGameplay(
      bp.genre,
      plan.cases.filter((c) => (c.level ?? "level-01") === id),
    );
  }
  await collect(path.join(root, "dist"));
  if (!files["index.html"]) throw Error("Missing dist/index.html");
  if (
    !Array.isArray(plan.assets) ||
    !plan.assets.length ||
    plan.assets.some((f) => typeof f !== "string" || !files[f])
  )
    throw Error("Inventory must list actual files in dist");
  const art = await auditAssets(source, files, bp, plan);
  const pack = path.join(temp, "level-01.zip");
  archive.end();
  await pipeline(archive.outputStream, createWriteStream(pack));
  await writeFile(
    path.join(temp, "cases.json"),
    JSON.stringify({
      cases: plan.cases,
      pipeline: bp.pipeline,
      genre: bp.genre,
      engine: bp.engine,
      profileMs: plan.profileMs,
      orientation: plan.orientation,
    }),
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  execFileSync(electron, [path.join(import.meta.dirname, "play.cjs"), temp], {
    timeout: 285000,
    windowsHide: true,
    env,
    stdio: "inherit",
  });
  const failure = await readFile(path.join(temp, "failure.txt"), "utf8").catch(
    () => null,
  );
  if (failure) throw Error(failure);
  const views = JSON.parse(
    await readFile(path.join(temp, "results.json"), "utf8"),
  );
  execFileSync(
    ffmpeg,
    [
      "-loglevel",
      "error",
      "-framerate",
      "12",
      "-i",
      path.join(temp, "frame-%03d.jpg"),
      ...(existsSync(path.join(temp, "gameplay.webm"))
        ? [
            "-i",
            path.join(temp, "gameplay.webm"),
            "-c:a",
            "aac",
            "-af",
            "apad",
            "-shortest",
          ]
        : []),
      "-pix_fmt",
      "yuv420p",
      path.join(temp, "gameplay.mp4"),
    ],
    { windowsHide: true, timeout: 75000 },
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
  for (const name of [
    "level-01.zip",
    "overview.png",
    "closeup.png",
    "phone.png",
    "gameplay.mp4",
  ]) {
    const target = path.join(root, "review", name);
    const stage = target + "." + randomUUID();
    await cp(path.join(temp, name), stage, {
      errorOnExist: true,
      force: false,
    });
    await rename(stage, target);
  }
  const build = sha(await readFile(pack));
  await save(evidence.assetReport, {
    bytes,
    assets: plan.assets,
    visualChecks: plan.visualChecks,
    art,
  });
  await save(evidence.performanceReport, {
    version: 2,
    build,
    views,
    files,
    inputs,
    lessons,
    fixes,
    base,
    levels,
  });
  await save(evidence.playtestReport, { cases: plan.cases, views });
  await save(evidence.spatialReport, {
    observations: plan.visualChecks,
    viewports: views.map((v) => v.width),
  });
  await save("design/first-level-review.json", {
    schemaVersion: 1,
    buildArtifact: "review/level-01.zip",
    buildId: build.slice(0, 16),
    managedVersion: 2,
    sliceId: levels.at(-1),
    pipeline: bp.pipeline,
    target: {
      engine: bp.engine,
      renderer: bp.rendering,
      device: "Desktop and emulated touch viewport",
    },
    checks: Object.fromEntries(
      [...checks, "performance", "gameplay", "packagedBuild"].map((k) => [
        k,
        "passed",
      ]),
    ),
    blockers: plan.blockers,
    evidence,
  });
  console.log(await checkFirstLevel(root));
}

// Only changed code, rules or test input consumes a repair. The lock protects manual and daemon runs alike.
async function fingerprint() {
  const hashes = Object.fromEntries(
    ["graphics", "logic", "rules", "playtest", "blueprint", "package"].map(
      (k) => [k, createHash("sha256")],
    ),
  );
  let budget = 36 * 1024 * 1024;
  async function scan(name) {
    const target = path.join(root, name);
    const info = await lstat(target).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (info?.isDirectory()) {
      for (const child of (await readdir(target)).sort())
        await scan(name + "/" + child);
    } else {
      const kind = name.startsWith("data/")
        ? "rules"
        : name === "design/playtest.json"
          ? "playtest"
          : name === "design/level-blueprint.json"
            ? "blueprint"
            : /\.(glb|webp|jpe?g|png|svg|avif|gif)$/i.test(name)
              ? "graphics"
              : /\.(m?js|html|wasm)$/i.test(name)
                ? "logic"
                : "package";
      const hash = hashes[kind];
      hash.update(JSON.stringify([name, info?.size]));
      if (info?.isFile() && (budget -= info.size) >= 0)
        hash.update(sha(await readFile(target)));
    }
  }
  for (const name of [
    "design/level-blueprint.json",
    "design/playtest.json",
    "data",
    "dist",
  ])
    await scan(name);
  return Object.fromEntries(
    Object.entries(hashes).map(([k, h]) => [k, h.digest("hex")]),
  );
}

const lock = path.join(root, "review/verify.lock");
let owned = false;
try {
  await mkdir(path.join(root, "review"), { recursive: true });
  for (const d of ["design", "review", "data"])
    if (!(await lstat(path.join(root, d))).isDirectory())
      throw Error("Expected real project directories");
  const existing = await lstat(lock).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (existing) {
    if (!existing.isFile() || Date.now() - existing.mtimeMs < 420000)
      throw Error("Playtest already running");
    await rm(lock);
  }
  await writeFile(lock, String(process.pid), { flag: "wx" });
  owned = true;
  const state = await json("review/status.json").catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return { attempt: 0 };
  });
  // compat: unversioned fork status before v2, remove after migration of pre-beta.6 projects.
  if (
    (state.version !== undefined && state.version !== 2) ||
    !Number.isInteger(state.attempt) ||
    state.attempt < 0 ||
    state.attempt > 4 ||
    (state.phase &&
      !["testing", "review", "repair", "blocked"].includes(state.phase))
  )
    throw Error(
      "Cannot read saved verification status. Preserve it for inspection.",
    );
  const reset = process.argv.includes("--reset");
  if (!reset && state.phase === "blocked")
    throw Error("Three repairs exhausted. Review the blocker before --reset.");
  const parts = await fingerprint();
  const candidate = sha(JSON.stringify(parts));
  const previous = reset ? [] : (state.failures ?? []);
  const repeated =
    previous.some((f) => f.candidate === candidate) ||
    (state.phase === "testing" && state.candidate === candidate);
  const attempt = reset
    ? 1
    : Math.max(
        1,
        state.attempt + (repeated || state.phase === "testing" ? 0 : 1),
      );
  const lessons = new Set(reset ? [] : (state.lessons ?? []));
  const pending = {
    version: 2,
    attempt,
    candidate,
    failures: previous,
    lessons: [...lessons],
  };
  await save("review/status.json", {
    ...pending,
    phase: "testing",
    startedAt: Date.now(),
  });
  try {
    await verify(
      [...lessons],
      previous.map(({ candidate, category, parts: before }) => ({
        candidate,
        category,
        changed: Object.keys(parts).filter(
          (k) => before && before[k] !== parts[k],
        ),
      })),
    );
    await save("review/status.json", {
      version: 2,
      phase: "review",
      attempt: 0,
      candidate,
    });
  } catch (error) {
    const reason = (
      await readFile(path.join(temp, "failure.txt"), "utf8").catch(() =>
        String(error.message),
      )
    ).slice(0, 1200);
    const category =
      feedback.find(([pattern]) => pattern.test(reason))?.[1] ??
      "inspect-build";
    lessons.add(category);
    const failures = [
      ...previous.filter((f) => f.candidate !== candidate),
      { candidate, category, reason, parts },
    ].slice(-4);
    await save("review/status.json", {
      ...pending,
      phase: attempt >= 4 ? "blocked" : "repair",
      reason,
      failures,
      lessons: [...lessons],
    });
    throw error;
  }
} finally {
  if (owned) await rm(lock, { force: true });
  await rm(temp, { recursive: true, force: true });
}
