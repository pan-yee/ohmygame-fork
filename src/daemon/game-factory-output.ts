import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { factoryStages, type FactoryRun } from "../shared/game-factory.js";
import { inspectModel3D } from "./model3d-inspect.js";

const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

async function regular(root: string, name: string, limit: number) {
  const file = path.join(root, name);
  const stat = await lstat(file);
  if (
    !stat.isFile() ||
    stat.size > limit ||
    path.relative(root, await realpath(file)) !== name.split("/").join(path.sep)
  )
    throw new Error("Invalid Game Factory file: " + name);
  return readFile(file);
}

async function models(
  files: Map<string, Buffer>,
): Promise<FactoryRun["assets"]> {
  const manifest = JSON.parse(files.get("assets/manifest.json")!.toString());
  if (
    manifest.schema_version !== 1 ||
    manifest.provider !== "original_local_procedural" ||
    manifest.credits_consumed !== 0 ||
    !Array.isArray(manifest.assets) ||
    !manifest.assets.length
  )
    throw new Error("Invalid offline asset manifest.");
  const assets: FactoryRun["assets"] = [];
  for (const item of manifest.assets) {
    const name = item.path;
    const model = files.get("assets/models/" + name);
    if (
      !model ||
      !/^[a-z][a-z0-9_]*\.glb$/.test(name) ||
      name !== item.id + ".glb" ||
      assets.some((asset) => asset.name === name) ||
      item.origin !== manifest.provider ||
      item.credits_consumed !== 0 ||
      item.tripo_task_id !== null ||
      sha256(model) !== item.sha256
    )
      throw new Error("Invalid model in Game Factory manifest.");
    const qc = JSON.parse(
      files.get("assets/qc/" + item.id + ".json")!.toString(),
    );
    const { triangles } = await inspectModel3D(model);
    if (
      qc.technical_pass !== true ||
      !triangles ||
      triangles !== item.triangles
    )
      throw new Error("Model failed quality checks: " + name);
    assets.push({ name, bytes: model.length, triangles, sha256: item.sha256 });
  }
  return assets;
}

// Pin the complete output manifest in the daemon's own data directory. Import
// from the same bytes we checked, never by copying a mutable build folder.
export async function verifiedFactoryOutput(
  root: string,
  run: FactoryRun,
  expected: { receipt: string } | { fingerprint: string },
) {
  const folder = path.join(root, "runs", run.id);
  if (path.relative(root, await realpath(folder)) !== path.join("runs", run.id))
    throw new Error("Invalid Game Factory output directory.");
  const bytes = await regular(folder, "state.json", 1024 * 1024);
  const receipt = sha256(bytes);
  const state = JSON.parse(bytes.toString());
  if (
    state.schema_version !== 1 ||
    state.brief_id !== run.id ||
    state.engine !== run.engine ||
    state.status !== "succeeded" ||
    ("receipt" in expected
      ? receipt !== expected.receipt
      : state.input_fingerprint !== expected.fingerprint)
  )
    throw new Error(
      "Game Factory state changed or incomplete. Run verification again.",
    );

  const files = new Map<string, Buffer>();
  let remaining = 64 * 1024 * 1024;
  for (const key of factoryStages) {
    const stage = state.stages?.[key];
    if (
      stage?.status !== "succeeded" ||
      !Array.isArray(stage.outputs) ||
      !stage.outputs.length
    )
      throw new Error("Incomplete Game Factory stage: " + key);
    for (const output of stage.outputs) {
      const name = output.path;
      if (
        typeof name !== "string" ||
        !/^([a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*$/.test(name) ||
        files.has(name) ||
        files.size >= 256
      )
        throw new Error("Invalid Game Factory output manifest.");
      const data = await regular(folder, name, remaining);
      if (data.length !== output.bytes || sha256(data) !== output.sha256)
        throw new Error("Game Factory output changed: " + name);
      files.set(name, data);
      remaining -= data.length;
    }
  }
  function json(name: string) {
    const file = files.get(name);
    if (!file) throw new Error("Missing Game Factory output: " + name);
    return JSON.parse(file.toString());
  }
  const budget = json("tasks/budget.json");
  const summary = json("report/summary.json");
  const qa = json("qa/report.json");
  const archive = files.get("dist/game.zip");
  if (
    budget.schema_version !== 1 ||
    budget.llm_enabled !== false ||
    budget.asset_provider !== "procedural" ||
    budget.tripo_approved_credits !== 0 ||
    budget.paid_retries !== 0 ||
    summary.code_provider !== "builtin" ||
    summary.tripo_calls !== 0 ||
    summary.tripo_credits_consumed !== 0 ||
    summary.published !== false
  )
    throw new Error("Game Factory violated the offline budget.");
  if (
    !archive ||
    summary.package_sha256 !== sha256(archive) ||
    summary.project_id !== run.id ||
    summary.engine !== run.engine ||
    summary.schema_version !== 1 ||
    summary.qa_passed !== true ||
    qa.engine !== run.engine ||
    qa.passed !== true ||
    !Array.isArray(qa.checks) ||
    !qa.checks.length ||
    qa.checks.some((check: { passed: boolean }) => check.passed !== true)
  )
    throw new Error("Missing or invalid Game Factory acceptance evidence.");
  if (run.route) {
    const spec = json("spec/game_spec.json");
    const assets = json("assets/manifest.json");
    if (
      run.engine !== "webgl" ||
      spec.route?.genre !== run.route.genre ||
      spec.route.rendering !== run.route.rendering ||
      spec.route.locale !== run.route.locale ||
      spec.route.targetEngine !== run.route.targetEngine ||
      spec.title !== run.title ||
      spec.seed !== run.seed ||
      spec.waves !== run.waves ||
      assets.provider !== "three-primitives" ||
      assets.credits_consumed !== 0 ||
      qa.validated_sha256 !== sha256(files.get("dist/index.html")!) ||
      !["desktop", "touch"].every((device) =>
        qa.checks.some(
          (check: { device: string; won: boolean; restarted: boolean }) =>
            check.device === device && check.won && check.restarted,
        ),
      )
    )
      throw new Error("Invalid route playtest or specification.");
  }
  return {
    receipt,
    files,
    assets: run.route ? [] : await models(files),
    packagePath: path.join(folder, "dist/game.zip"),
  };
}
