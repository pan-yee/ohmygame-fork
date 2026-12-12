import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { factoryStages, type FactoryRun } from "../shared/game-factory.js";
import {
  registerProjectProcess,
  terminateProjectProcess,
} from "./process-lifecycle.js";

export class FactoryBlocked extends Error {}

const python =
  process.platform === "win32"
    ? ".venv/Scripts/python.exe"
    : ".venv/bin/python";

export async function factoryAvailable(root: string) {
  if (!path.isAbsolute(root)) return false;
  for (const name of [python, "pipeline.py", "briefs/warring_states.json"]) {
    if (!(await stat(path.join(root, name)).catch(() => undefined))?.isFile())
      return false;
  }
  return true;
}

// Do not forward provider credentials, shell startup options or Python search paths.
function environment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "LANG",
    "XDG_RUNTIME_DIR",
    "GODOT_EXECUTABLE",
  ])
    if (process.env[key]) env[key] = process.env[key];
  return { ...env, PYTHONUTF8: "1", PYTHONNOUSERSITE: "1" };
}

function invoke(
  root: string,
  args: string[],
  run: FactoryRun,
  signal: AbortSignal,
  script = "pipeline.py",
): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(
      path.join(root, python),
      ["-B", "-X", "utf8", script, ...args],
      {
        cwd: root,
        windowsHide: true,
        env: environment(),
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    registerProjectProcess(child);
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      void terminateProjectProcess(child).catch(() => child.kill());
    }
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, 10 * 60_000);
    let output = "";
    let error = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      if (stopped) return;
      output += text;
      if (output.length > 1024 * 1024) stop();
    });
    createInterface({ input: child.stderr }).on("line", (line) => {
      try {
        const event = JSON.parse(line);
        if (typeof event.error === "string") error = event.error.slice(0, 800);
        const stage = factoryStages.find((name) => name === event.stage);
        if (!stage) return;
        switch (event.event) {
          case "stage_started":
            run.stages[stage] = "running";
            break;
          case "stage_succeeded":
            run.stages[stage] = "succeeded";
            break;
          case "stage_cached":
            run.stages[stage] = "cached";
            break;
          case "stage_failed":
            run.stages[stage] = "failed";
            break;
          case "stage_blocked":
            run.stages[stage] = "blocked";
            break;
        }
      } catch {
        error = line.slice(0, 800);
      }
    });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (stopped)
        reject(
          new Error("Game Factory stopped or exceeded the local run limit."),
        );
      else if (code === 3)
        reject(new FactoryBlocked(error || "Game Factory blocked."));
      else if (code !== 0)
        reject(new Error(error || "Game Factory exited without a result."));
      else resolve(output);
    });
  });
}

// Never accept paths, provider options, scripts or a user-supplied config over HTTP.
// Both commands receive the same private inputs; only the Python runner owns checkpoints.
export async function executeFactory(
  root: string,
  data: string,
  run: FactoryRun,
  resume: boolean,
  signal: AbortSignal,
) {
  if (run.route) {
    const repo = fileURLToPath(new URL("../../", import.meta.url));
    const { build } = await import("esbuild");
    const result = await build({
      absWorkingDir: repo,
      entryPoints: ["plugins/game-route-starters/production/factory-game.mjs"],
      write: false,
      bundle: true,
      format: "iife",
      minify: true,
      platform: "browser",
      target: "es2022",
    });
    const folder = await mkdtemp(path.resolve(data, "inputs-"));
    try {
      const { id, title, seed, waves, route, retries } = run;
      await writeFile(
        path.join(folder, "game.js"),
        result.outputFiles[0]!.contents,
      );
      await writeFile(
        path.join(folder, "brief.json"),
        JSON.stringify({
          id,
          title,
          seed,
          waves,
          route,
          retries,
          browser: process.env.OHMYGAME_FACTORY_BROWSER,
        }),
      );
      const response = await invoke(
        root,
        [folder],
        run,
        signal,
        path.join(repo, "scripts/game-factory-routes.py"),
      );
      const output = JSON.parse(response);
      if (output.id !== id || !/^[a-f0-9]{64}$/.test(output.fingerprint))
        throw new Error("Invalid route build.");
      return output.fingerprint as string;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  const template = JSON.parse(
    await readFile(path.join(root, "briefs/warring_states.json"), "utf8"),
  );
  if (
    template.schema_version !== 1 ||
    template.genre !== "camp_defense" ||
    !template.gameplay
  )
    throw new FactoryBlocked("Unsupported Game Factory template.");
  const brief = {
    ...template,
    id: run.id,
    title: run.title,
    engine: run.engine,
    seed: run.seed,
    gameplay: { ...template.gameplay, wave_count: run.waves },
  };
  const config = {
    schema_version: 1,
    mode: "offline",
    engine: run.engine,
    code_provider: "builtin",
    design_provider: "builtin",
    max_local_retries: run.retries,
    ai: { enabled: false, max_repair_attempts: 0, max_calls_per_run: 0 },
    assets: {
      provider: "procedural",
      tripo_approved_credits: 0,
      paid_retries: 0,
    },
    qa: {
      required: true,
      browser_executable:
        run.engine === "webgl"
          ? process.env.OHMYGAME_FACTORY_BROWSER
          : undefined,
    },
    publish: { enabled: false },
  };
  const inputs = await mkdtemp(path.resolve(data, "inputs-"));
  try {
    const source = path.join(inputs, "brief.json");
    const policy = path.join(inputs, "config.json");
    await writeFile(source, JSON.stringify(brief), { flag: "wx" });
    await writeFile(policy, JSON.stringify(config), { flag: "wx" });
    const args = [
      "--brief",
      source,
      "--config",
      policy,
      "--run-dir",
      "runs/" + run.id,
    ];
    const plan = JSON.parse(await invoke(root, ["plan", ...args], run, signal));
    const limits = plan.configured_limits;
    if (
      plan.schema_version !== 1 ||
      plan.brief_id !== run.id ||
      plan.engine !== run.engine ||
      plan.genre !== "camp_defense" ||
      plan.execution_mode !== "offline" ||
      plan.provider !== "builtin" ||
      plan.design_provider !== "builtin" ||
      plan.max_local_retries !== run.retries ||
      limits?.ai_enabled !== false ||
      limits.ai_max_calls_per_run !== 0 ||
      limits.ai_max_repair_attempts !== 0 ||
      limits.asset_provider !== "procedural" ||
      limits.tripo_approved_credits !== 0 ||
      limits.publish_enabled !== false ||
      plan.network_actions_performed !== 0 ||
      !/^[a-f0-9]{64}$/.test(plan.input_fingerprint) ||
      JSON.stringify(plan.stages) !== JSON.stringify(factoryStages)
    )
      throw new FactoryBlocked(
        "The production plan does not match the offline policy.",
      );
    const result = JSON.parse(
      await invoke(root, [resume ? "resume" : "run", ...args], run, signal),
    );
    if (
      result.status !== "succeeded" ||
      result.input_fingerprint !== plan.input_fingerprint
    )
      throw new Error("Game Factory result does not match the plan.");
    return plan.input_fingerprint as string;
  } finally {
    await rm(inputs, { recursive: true, force: true });
  }
}
