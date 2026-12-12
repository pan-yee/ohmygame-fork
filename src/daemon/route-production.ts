import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, realpath, writeFile, lstat, readdir } from "node:fs/promises";
import path from "node:path";
import type { ProjectState, ProductionRoute } from "../shared/contracts.js";
import { checkFirstLevel } from "./first-level-review.js";

async function optional(file: string) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export function routeProduction(root: string, data: string) {
  const plugin = path.join(root, "plugins/game-route-starters");
  const library = path.join(data, "production");
  const record = (p: ProjectState) => path.join(library, p.id + ".json");
  const managed = async (p: ProjectState) => optional(record(p));

  async function prepare(route: ProductionRoute) {
    const config = await optional(path.join(plugin, "routes.json"));
    const recipe = (await optional(path.join(plugin, "production/recipes.json")))?.[route.genre];
    if (
      !recipe?.rules ||
      !config?.engines.includes(route.engine) ||
      !config.renderingModes.includes(route.rendering)
    )
      throw new Error("Unsupported production route or missing starter plugin.");
    const pipeline = route.rendering.toLowerCase();
    const guide =
      pipeline === "3d"
        ? ["metre scale", "camera collision", "contact shadows", "PBR and AO", "LOD"]
        : pipeline === "2.5d"
          ? ["orthographic projection", "foot pivots", "inverse picking", "occlusion at equal depth"]
          : ["consistent sprite pivots", "transparent atlas", "independent hitboxes", "touch-safe HUD"];
    const key = route.genre + "-" + pipeline;
    const lesson = await optional(path.join(library, key + ".lesson.json"));
    const script = path.join(plugin, "production/check.mjs");
    await readFile(script);
    const guideText = await readFile(path.join(plugin, "production/guide.md"));
    const mechanics = await readFile(path.join(plugin, "production/mechanics.mjs"));
    return async (p: ProjectState) => {
      const blueprint = {
        schemaVersion: 1,
        ...route,
        pipeline,
        ...recipe,
        levels: ["level-01"],
        art: {
          guide,
          palette: ["#283742", "#89ad89", "#efc677", "#f3e7d0"],
          heroLimit: 3,
          direction:
            "Lock a style reference, silhouettes, value hierarchy, lighting and scale before producing variants.",
        },
        feedback: ["anticipation", "contact", "recoil", "recovery", "audio cue", "visible state change"],
        viewports: [
          [1280, 720],
          [390, 844],
        ],
        budgets: { frameP95Ms: 50, downloadMB: 30 },
        processAssets:
          "node " +
          JSON.stringify(path.join(plugin, "production/assets.mjs").replaceAll("\\", "/")) +
          " ." +
          (pipeline === "2.5d" ? " --iso" : ""),
        verify: "node " + JSON.stringify(script.replaceAll("\\", "/")) + " .",
        previousBenchmark: lesson ?? null,
      };
      await mkdir(library, { recursive: true });
      await writeFile(record(p), JSON.stringify({ key, pipeline, engine: route.engine }), { flag: "wx" });
      for (const folder of ["design", "data", "starter"]) {
        const dest = path.join(p.workspacePath, folder);
        await mkdir(dest, { recursive: true });
        if ((await lstat(dest)).isSymbolicLink()) throw new Error("Invalid starter directory.");
      }
      const save = (file: string, value: unknown) =>
        writeFile(path.join(p.workspacePath, file), JSON.stringify(value, null, 2), { flag: "wx" });
      await writeFile(path.join(p.workspacePath, "design/production.md"), guideText, { flag: "wx" });
      await save("design/level-blueprint.json", blueprint);
      await save("data/level-01.json", recipe.rules);
      await save("design/playtest.json", { cases: [], visualChecks: {}, assets: [] });
      await writeFile(path.join(p.workspacePath, "starter/mechanics.mjs"), mechanics, { flag: "wx" });
    };
  }

  async function inspect(p: ProjectState, approve?: string) {
    const config = await managed(p);
    if (!config) return { status: "unmanaged" };
    const w = await realpath(p.workspacePath);
    const status = await optional(path.join(w, "review/status.json"));
    if (status?.phase !== "review")
      throw new Error(status?.reason || "Complete the production playtest first.");
    const review = await checkFirstLevel(w);
    const manifest = await optional(path.join(w, "design/first-level-review.json"));
    if (
      review.pipeline !== config.pipeline ||
      manifest.target.engine !== config.engine ||
      manifest.buildArtifact !== "review/level-01.zip" ||
      manifest.evidence.performanceReport !== "review/performance.json"
    )
      throw new Error("Route or review package mismatch.");
    const media = {
      overview: "overview.png",
      closeup: "closeup.png",
      viewportComparison: "phone.png",
      gameplay: "gameplay.mp4",
    };
    if (Object.entries(media).some(([k, file]) => manifest.evidence[k] !== "review/" + file))
      throw new Error("The displayed evidence must match the reviewed files.");
    const metrics = await optional(path.join(w, "review/performance.json"));
    if (
      metrics?.build !== review.buildSha256 ||
      !Array.isArray(metrics.views) ||
      metrics.views.length !== 2 ||
      metrics.views.some(
        (v: { width: number; height: number; p95: number; cases: number }, index: number) =>
          v.width !== [1280, 390][index] ||
          v.height !== [720, 844][index] ||
          !Number.isFinite(v.p95) ||
          !(v.p95 > 0 && v.p95 <= 50 && v.cases >= 3),
      )
    )
      throw new Error("Run the production playtest on both viewports.");
    for (const file of ["design/level-blueprint.json", "design/playtest.json", "data/level-01.json"]) {
      if (metrics.inputs?.[file] !== digest(await readFile(path.join(w, file))))
        throw new Error("Blueprint, playtest or level data changed. Rebuild and review.");
    }
    const files: Record<string, string> = Object.create(null);
    let size = 0;
    async function scan(dir: string, prefix = "") {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid distribution.");
      for (const item of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        if (item.isDirectory()) await scan(file, prefix + item.name + "/");
        else if (item.isFile()) {
          size += (await lstat(file)).size;
          if (size > 30 * 1024 * 1024) throw new Error("Distribution exceeds 30 MiB.");
          files[prefix + item.name] = digest(await readFile(file));
        } else throw new Error("Unexpected distribution link.");
      }
    }
    await scan(path.join(w, "dist"));
    if (
      !files["index.html"] ||
      Object.keys(files).length !== Object.keys(metrics.files).length ||
      Object.keys(files).some((key) => metrics.files[key] !== files[key])
    )
      throw new Error("Distribution changed. Rebuild and review.");
    const seal = path.join(library, p.id + ".receipt.json");
    if (approve !== undefined) {
      if (approve !== review.reviewSha256) throw new Error("Review changed. Refresh before approving.");
      const receipt = {
        ...review,
        decision: "approved",
        score: 10,
        approvedAt: new Date().toISOString(),
        reviewer: "Local reviewer",
      };
      const dest = path.join(w, "design/first-level-approval.json");
      if (path.dirname(await realpath(path.dirname(dest))) !== w) throw new Error("Invalid design path.");
      if (await optional(dest)) {
        const info = await lstat(dest);
        if (!info.isFile() || info.nlink !== 1) throw new Error("Invalid receipt file.");
      }
      const { rename } = await import("node:fs/promises");
      const tmp = dest + "." + crypto.randomUUID();
      await writeFile(tmp, JSON.stringify(receipt, null, 2), { flag: "wx" });
      await rename(tmp, dest);
      await writeFile(seal, JSON.stringify(receipt));
      await writeFile(
        path.join(library, config.key + ".lesson.json"),
        JSON.stringify({
          engine: config.engine,
          sha256: review.buildSha256,
          p95: metrics.views.map((v: { p95: number }) => v.p95),
          bytes: (await lstat(path.join(w, manifest.buildArtifact))).size,
          cases: Number(metrics.views[0].cases),
          priorFailures: [
            "profile-frame-time",
            "check-camera-and-loading",
            "verify-gameplay-state",
            "audit-asset-budget",
            "complete-visual-review",
            "inspect-build",
          ].filter((k) => Array.isArray(metrics.lessons) && metrics.lessons.includes(k)),
        }),
      );
    }
    const approved = (await optional(seal))?.reviewSha256 === review.reviewSha256;
    if (approved) await checkFirstLevel(w, review.buildId);
    return { ...review, status: approved ? "approved" : "ready", views: metrics.views };
  }
  async function requireApproval(p: ProjectState) {
    const result = await inspect(p);
    if (result.status === "ready") throw new Error("First-level approval required.");
  }
  const testing = new Set<string>();
  async function afterTurn(p: ProjectState) {
    if (p.type !== "web-game" || !(await managed(p)) || testing.has(p.id)) return;
    testing.add(p.id);
    try {
      const status = await optional(path.join(p.workspacePath, "review/status.json"));
      if (status?.phase === "blocked" || status?.phase === "testing") return;
      if (status?.phase === "review") {
        try {
          await inspect(p);
          return;
        } catch {
          /* Recheck a changed distribution. */
        }
      }
      const plan = await optional(path.join(p.workspacePath, "design/playtest.json"));
      if (
        !plan?.cases?.length ||
        !(await lstat(path.join(p.workspacePath, "dist/index.html")).catch(() => null))?.isFile()
      )
        return;
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
      await promisify(execFile)(
        process.execPath,
        [path.join(plugin, "production/check.mjs"), p.workspacePath],
        { timeout: 150000, windowsHide: true, env },
      );
    } finally {
      testing.delete(p.id);
    }
  }
  return { prepare, inspect, requireApproval, managed, afterTurn };
}
