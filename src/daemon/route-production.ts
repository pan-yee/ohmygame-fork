import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  rename,
  mkdir,
  readFile,
  realpath,
  writeFile,
  lstat,
  readdir,
} from "node:fs/promises";
import path from "node:path";
import type { ProjectState, ProductionRoute } from "../shared/contracts.js";
import type { FactoryRun } from "../shared/game-factory.js";
import { productionPlan } from "./production-plan.js";
import { checkFirstLevel } from "./first-level-review.js";

async function optional(file: string) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

const digest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

async function atomic(name: string, value: unknown) {
  const temp = name + "." + randomUUID();
  await writeFile(temp, JSON.stringify(value), { flag: "wx" });
  await rename(temp, name);
}

export function routeProduction(root: string, data: string) {
  const plugin = path.join(root, "plugins/game-route-starters");
  const library = path.join(data, "production");
  const record = (p: ProjectState) => path.join(library, p.id + ".json");
  const managed = async (p: ProjectState) => optional(record(p));

  async function prepare(
    route: ProductionRoute,
    seed?: FactoryRun,
    report?: Buffer,
  ) {
    const config = await optional(path.join(plugin, "routes.json"));
    const recipe = (
      await optional(path.join(plugin, "production/recipes.json"))
    )?.[route.genre];
    if (
      !recipe?.rules ||
      !(
        config?.engines.includes(route.engine) ||
        (seed && !seed.route && route.engine === "WebGL")
      ) ||
      !config.renderingModes.includes(route.rendering)
    )
      throw new Error(
        "Unsupported production route or missing starter plugin.",
      );
    if (
      seed &&
      (seed.engine !== "webgl" ||
        route.genre !== (seed.route?.genre ?? "towerDefense") ||
        route.rendering !== (seed.route?.rendering ?? "3D") ||
        (!seed.route && route.engine !== "WebGL") ||
        (seed.route && route.engine === "WebGL"))
    )
      throw new Error(
        "The selected route does not match the verified prototype.",
      );
    const pipeline = route.rendering.toLowerCase();
    const guide =
      pipeline === "3d"
        ? [
            "metre scale",
            "camera collision",
            "contact shadows",
            "PBR and AO",
            "LOD",
          ]
        : pipeline === "2.5d"
          ? [
              "orthographic projection",
              "foot pivots",
              "inverse picking",
              "occlusion at equal depth",
            ]
          : [
              "consistent sprite pivots",
              "transparent atlas",
              "independent hitboxes",
              "touch-safe HUD",
            ];
    const key =
      route.genre +
      "-" +
      pipeline +
      "-" +
      digest(Buffer.from(route.engine)).slice(0, 12) +
      "-desktop-touch";
    const historyPath = path.join(library, key + ".history.json");
    const history = await optional(historyPath);
    if (history && (history.version !== 1 || !Array.isArray(history.samples)))
      throw new Error(
        "Unknown benchmark history format. Preserve the original.",
      );
    // compat: read legacy single benchmark only for its own engine until beta.7, 2027-03-01.
    const old = await optional(
      path.join(library, route.genre + "-" + pipeline + ".lesson.json"),
    );
    const lesson =
      history?.samples.at(-1) ?? (old?.engine === route.engine ? old : null);
    const defaults = config.presets[route.genre];
    const recommended =
      defaults.engine === route.engine &&
      defaults.rendering === route.rendering;
    const adapter =
      pipeline === "3d" &&
      !["Three.js", "React Three Fiber", "Babylon.js", "WebGL"].includes(
        route.engine,
      );
    const script = path.join(plugin, "production/check.mjs");
    await readFile(script);
    const guideText = await readFile(path.join(plugin, "production/guide.md"));
    const { build } = await import("esbuild");
    const bundle = await build({
      entryPoints: [path.join(plugin, "production/mechanics.mjs")],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      write: false,
    });
    const mechanics = bundle.outputFiles[0]!.contents;
    const verifiedRules =
      seed?.route && report && JSON.parse(report.toString("utf8")).rules;
    const rules = verifiedRules ?? recipe.rules;
    return async (p: ProjectState) => {
      const blueprint = {
        schemaVersion: 1,
        ...route,
        pipeline,
        ...recipe,
        rules,
        ...(seed && {
          prototype: {
            id: seed.id,
            seed: seed.seed,
            waves: seed.waves,
            engine: seed.route ? "Three.js" : "WebGL",
            entry: "index.html",
            report: "qa_report.json",
            spec: "game_spec.json",
            targetEngine: route.engine,
            requiresPort: seed.route ? route.engine !== "Three.js" : false,
            approved: false,
          },
        }),
        levels: ["level-01"],
        routeSupport: adapter
          ? "requires-3d-adapter"
          : recommended
            ? "recommended"
            : "custom",
        art: {
          guide,
          palette: ["#283742", "#89ad89", "#efc677", "#f3e7d0"],
          heroLimit: 3,
          direction:
            "Lock a style reference, silhouettes, value hierarchy, lighting and scale before producing variants.",
        },
        feedback: [
          "anticipation",
          "contact",
          "recoil",
          "recovery",
          "audio cue",
          "visible state change",
        ],
        viewports: [
          [1280, 720],
          [390, 844],
        ],
        budgets: {
          frameP95Ms: 50,
          downloadMB: 30,
          sceneTriangles: 250000,
          drawCalls: 300,
          textureMB: 128,
        },
        processAssets:
          "node " +
          JSON.stringify(
            path.join(plugin, "production/assets.mjs").replaceAll("\\", "/"),
          ) +
          " ." +
          (pipeline === "2.5d" ? " --iso" : ""),
        verify: "node " + JSON.stringify(script.replaceAll("\\", "/")) + " .",
        previousBenchmark: lesson ?? null,
      };
      await mkdir(library, { recursive: true });
      await writeFile(
        record(p),
        JSON.stringify({
          version: 2,
          key,
          genre: route.genre,
          pipeline,
          engine: route.engine,
        }),
        { flag: "wx" },
      );
      for (const folder of ["design", "data", "starter"]) {
        const dest = path.join(p.workspacePath, folder);
        await mkdir(dest, { recursive: true });
        if ((await lstat(dest)).isSymbolicLink())
          throw new Error("Invalid starter directory.");
      }
      const save = (file: string, value: unknown) =>
        writeFile(
          path.join(p.workspacePath, file),
          JSON.stringify(value, null, 2),
          { flag: "wx" },
        );
      await writeFile(
        path.join(p.workspacePath, "design/production.md"),
        guideText,
        { flag: "wx" },
      );
      await save("design/level-blueprint.json", blueprint);
      // The generated HTML is the tested reference. Only a new, verified
      // candidate in dist can enter first-level review.
      if (seed?.route) {
        for (const file of [
          "factory-game.mjs",
          "factory-game.html",
          "recipes.json",
        ]) {
          await writeFile(
            path.join(p.workspacePath, "starter", file),
            await readFile(path.join(plugin, "production", file)),
            { flag: "wx" },
          );
        }
      }
      await save("data/level-01.json", rules);
      await save("design/playtest.json", {
        version: 2,
        cases: [],
        visualChecks: {},
        assets: [],
        blockers: [],
      });
      await writeFile(
        path.join(p.workspacePath, "starter/mechanics.mjs"),
        mechanics,
        { flag: "wx" },
      );
    };
  }

  async function inspect(p: ProjectState, approve?: string) {
    const config = await managed(p);
    if (!config) return { status: "unmanaged" };
    const w = await realpath(p.workspacePath);
    const status = await optional(path.join(w, "review/status.json"));
    if (status?.phase !== "review")
      throw new Error(
        status?.reason || "Complete the production playtest first.",
      );
    const review = await checkFirstLevel(w);
    const manifest = await optional(
      path.join(w, "design/first-level-review.json"),
    );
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
    if (
      Object.entries(media).some(
        ([k, file]) => manifest.evidence[k] !== "review/" + file,
      )
    )
      throw new Error("The displayed evidence must match the reviewed files.");
    const { bp, plan, levels, inputs, base, checks } = await productionPlan(w);
    if (
      manifest.managedVersion !== 2 ||
      manifest.sliceId !== levels.at(-1) ||
      bp.engine !== config.engine ||
      bp.pipeline !== config.pipeline ||
      (config.genre
        ? config.genre !== bp.genre
        : config.key !== bp.genre + "-" + config.pipeline) ||
      bp.rendering.toLowerCase() !== bp.pipeline ||
      checks.some((key) => manifest.checks?.[key] !== "passed")
    )
      throw new Error(
        "Run the current production checks on the selected route.",
      );
    const metrics = await optional(path.join(w, "review/performance.json"));
    const landscape = plan.orientation === "landscape";
    if (
      metrics?.version !== 2 ||
      metrics.build !== review.buildSha256 ||
      metrics.base !== base ||
      !Array.isArray(metrics.views) ||
      metrics.views.length !== 2 ||
      metrics.views.some(
        (
          v: {
            width: number;
            height: number;
            p95: number;
            p99: number;
            cases: number;
            canvasCoverage: number;
            inputKind: string;
            visibleChanges: number;
            frameSource: string;
          },
          index: number,
        ) =>
          v.width !== [1280, landscape ? 844 : 390][index] ||
          v.height !== [720, landscape ? 390 : 844][index] ||
          !Number.isFinite(v.p95) ||
          !Number.isFinite(v.p99) ||
          v.p99 < v.p95 ||
          !(v.p95 > 0 && v.p95 <= 50 && v.cases === plan.cases.length) ||
          v.inputKind !== (index ? "touch" : "desktop") ||
          !(v.visibleChanges >= 2) ||
          (bp.pipeline === "3d" &&
            (!(v.canvasCoverage >= 0.4) || v.frameSource !== "graphics")),
      )
    )
      throw new Error(
        "Run the production playtest on both viewports with the current rules.",
      );
    for (const [file, sha] of Object.entries(inputs)) {
      if (metrics.inputs?.[file] !== sha)
        throw new Error(
          "Blueprint, playtest or level data changed. Rebuild and review.",
        );
    }
    const baselinePath = path.join(library, p.id + ".baseline.json");
    const baseline = await optional(baselinePath);
    if (
      baseline &&
      (baseline.version !== 1 || !baseline.reviewSha256 || !baseline.base)
    )
      throw new Error(
        "Cannot read the first-level baseline. Preserve it before continuing.",
      );
    if (levels.length > 1 && (!baseline || baseline.base !== base))
      throw new Error(
        "Before expanding, approve level-01 with its original blueprint, rules and test cases. Re-review changed baseline content separately.",
      );
    const files: Record<string, string> = Object.create(null);
    let size = 0;
    async function scan(dir: string, prefix = "") {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error("Invalid distribution.");
      for (const item of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        if (item.isDirectory()) await scan(file, prefix + item.name + "/");
        else if (item.isFile()) {
          size += (await lstat(file)).size;
          if (size > 30 * 1024 * 1024)
            throw new Error("Distribution exceeds 30 MiB.");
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
      if (approve !== review.reviewSha256)
        throw new Error("Review changed. Refresh before approving.");
      const receipt = {
        ...review,
        decision: "approved",
        score: 10,
        approvedAt: new Date().toISOString(),
        reviewer: "Local reviewer",
      };
      const dest = path.join(w, "design/first-level-approval.json");
      if (path.dirname(await realpath(path.dirname(dest))) !== w)
        throw new Error("Invalid design path.");
      if (await optional(dest)) {
        const info = await lstat(dest);
        if (!info.isFile() || info.nlink !== 1)
          throw new Error("Invalid receipt file.");
      }

      const historyKey =
        bp.genre +
        "-" +
        config.pipeline +
        "-" +
        digest(Buffer.from(config.engine)).slice(0, 12) +
        "-desktop-touch";
      const historyFile = path.join(library, historyKey + ".history.json");
      const history = await optional(historyFile);
      if (history && (history.version !== 1 || !Array.isArray(history.samples)))
        throw new Error("Cannot update unknown history version.");
      if (!/^[a-f0-9]{64}$/.test(status.candidate))
        throw new Error("Missing verified candidate ID.");
      if (levels.length === 1) {
        // Keep the approved first slice separate from the evidence of the next candidate.
        const target = path.join(
          library,
          p.id + "." + review.buildSha256 + ".zip",
        );
        const bytes = await readFile(path.join(w, manifest.buildArtifact));
        if (digest(bytes) !== review.buildSha256)
          throw new Error("Review archive changed.");
        await writeFile(target, bytes);
        await atomic(baselinePath, {
          version: 1,
          ...receipt,
          base,
          inputs,
          files,
        });
      }
      await atomic(dest, receipt);
      await atomic(seal, { version: 2, ...receipt, files, base });
      const actions = {
        "profile-frame-time":
          "Replay a busy scene and compare frame intervals before and after reducing draw calls.",
        "check-camera-and-loading":
          "Verify asset loading, camera bounds and the close-up against the saved frame.",
        "verify-gameplay-state":
          "Replay the failing input with deterministic timing, including loss and restart.",
        "audit-asset-budget":
          "Recheck exported geometry, texture and animation budgets in the packaged game.",
        "complete-visual-review":
          "Recheck unresolved art and audio observations with evidence from this build.",
        "inspect-build":
          "Reopen the offline package and compare the entry point and assets.",
      };
      const priorFailures = Object.keys(actions).filter(
        (k) => Array.isArray(metrics.lessons) && metrics.lessons.includes(k),
      );
      const sample = {
        engine: config.engine,
        sha256: review.buildSha256,
        approvedAt: receipt.approvedAt,
        p95: metrics.views.map((v: { p95: number }) => v.p95),
        p99: metrics.views.map((v: { p99: number }) => v.p99),
        viewports: metrics.views.map((v: { width: number; height: number }) => [
          v.width,
          v.height,
        ]),
        bytes: (await lstat(path.join(w, manifest.buildArtifact))).size,
        cases: Number(metrics.views[0].cases),
        priorFailures,
        regressionChecks: priorFailures.map(
          (k) => actions[k as keyof typeof actions],
        ),
        resolved: (Array.isArray(metrics.fixes) ? metrics.fixes : [])
          .slice(-4)
          .filter(
            (f: { candidate: string; category: string }) =>
              /^[a-f0-9]{64}$/.test(f?.candidate) &&
              priorFailures.includes(f?.category),
          )
          .map(
            (f: {
              candidate: string;
              category: string;
              changed?: string[];
            }) => ({
              before: f.candidate,
              after: status.candidate,
              category: f.category,
              changed: [
                "graphics",
                "logic",
                "rules",
                "playtest",
                "blueprint",
                "package",
              ].filter(
                (k) => Array.isArray(f.changed) && f.changed.includes(k),
              ),
            }),
          ),
      };
      const samples = (history?.samples ?? []).filter(
        (s: { sha256: string }) => s.sha256 !== sample.sha256,
      );
      await atomic(historyFile, {
        version: 1,
        samples: [...samples.slice(-9), sample],
      });
    }
    const approvedReceipt = await optional(seal);
    const approved =
      approvedReceipt?.version === 2 &&
      approvedReceipt.reviewSha256 === review.reviewSha256;
    if (approved) await checkFirstLevel(w, review.buildId);
    return {
      ...review,
      status: approved ? "approved" : "ready",
      views: metrics.views,
    };
  }
  async function requireApproval(p: ProjectState) {
    const result = await inspect(p);
    if (result.status === "ready")
      throw new Error("First-level approval required.");
  }
  async function approvedBuild(p: ProjectState) {
    if (!(await managed(p))) return;
    const result = await inspect(p);
    if (result.status !== "approved" || !("reviewSha256" in result))
      throw new Error("Human approval required before packaging.");
    const seal = await optional(path.join(library, p.id + ".receipt.json"));
    if (
      seal?.version !== 2 ||
      seal.reviewSha256 !== result.reviewSha256 ||
      seal.buildSha256 !== result.buildSha256 ||
      !seal.files?.["index.html"]
    )
      throw new Error(
        "Missing or stale approved build. Review the current version.",
      );
    return {
      archive: path.join(p.workspacePath, "review", "level-01.zip"),
      sha256: result.buildSha256,
      files: seal.files as Record<string, string>,
      async replay(directory: string) {
        const { bp, plan } = await productionPlan(p.workspacePath);
        await writeFile(
          path.join(directory, "cases.json"),
          JSON.stringify({
            cases: plan.cases,
            pipeline: bp.pipeline,
            genre: bp.genre,
            engine: bp.engine,
            profileMs: plan.profileMs,
            orientation: plan.orientation,
          }),
          { flag: "wx" },
        );
        const electron = (await import("electron")).default;
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        await promisify(execFile)(
          typeof electron === "string" ? electron : process.execPath,
          [path.join(plugin, "production/play.cjs"), directory],
          { env, windowsHide: true, timeout: 285000 },
        );
        const current = await inspect(p);
        if (
          current.status !== "approved" ||
          !("reviewSha256" in current) ||
          current.reviewSha256 !== result.reviewSha256
        )
          throw new Error(
            "Approval changed while verifying the final package.",
          );
      },
    };
  }
  async function turnNotice(p: ProjectState) {
    if (p.type !== "web-game" || !(await managed(p))) return;
    const state = await optional(
      path.join(p.workspacePath, "review/status.json"),
    ).catch(() => undefined);
    if (state?.phase === "blocked")
      return "Production verification exhausted the authorized repair attempts. Keep the blocker visible. Do not reset or expand without a new decision.";
    if (state?.phase === "repair")
      return "The last production check failed. Inspect review/status.json as diagnostic data. When continuing implementation, fix the cause, rebuild and verify in this turn. Only changed candidates count. Never approve or publish automatically.";
    return "This is a managed route. Follow design/production.md and the blueprint. Use local tools only. Require check_first_level with the approved build ID before expanding.";
  }
  const testing = new Set<string>();
  async function afterTurn(p: ProjectState) {
    if (p.type !== "web-game" || !(await managed(p)) || testing.has(p.id))
      return;
    testing.add(p.id);
    try {
      const status = await optional(
        path.join(p.workspacePath, "review/status.json"),
      );
      if (
        status?.phase === "blocked" ||
        (status?.phase === "testing" && Date.now() - status.startedAt < 420000)
      )
        return;
      if (status?.phase === "review") {
        try {
          await inspect(p);
          return;
        } catch {
          /* Recheck a changed distribution. */
        }
      }
      const plan = await optional(
        path.join(p.workspacePath, "design/playtest.json"),
      );
      if (
        !plan?.cases?.length ||
        !(
          await lstat(path.join(p.workspacePath, "dist/index.html")).catch(
            () => null,
          )
        )?.isFile()
      )
        return;
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
      await promisify(execFile)(
        process.execPath,
        [path.join(plugin, "production/check.mjs"), p.workspacePath],
        { timeout: 390000, windowsHide: true, env },
      );
    } finally {
      testing.delete(p.id);
    }
  }
  return {
    prepare,
    inspect,
    requireApproval,
    managed,
    afterTurn,
    approvedBuild,
    turnNotice,
  };
}
