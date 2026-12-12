import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { expect, it, onTestFinished, vi } from "vitest";
import { registerGameFactoryRoutes } from "../src/daemon/game-factory.js";
import * as cli from "../src/daemon/game-factory-cli.js";
import {
  factoryStages,
  factoryGenres,
  type FactoryRun,
  type FactoryState,
} from "../src/shared/game-factory.js";
import { model3DFixture } from "./model3d-fixture.js";

const brief = {
  title: "Camp",
  engine: "webgl",
  waves: 4,
  seed: 731,
  retries: 0,
};
const fingerprint = "1".repeat(64);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-")));
  const data = path.join(root, "game-factory");
  const app = Fastify();
  const imported = vi.fn(async () => {
    throw new Error("Unexpected import");
  });
  registerGameFactoryRoutes(app, root, imported, root);
  onTestFinished(async () => {
    await app.close();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });
  const post = (suffix = "", payload: object = brief) =>
    app.inject({ method: "POST", url: "/game-factory" + suffix, payload });
  const list = async () =>
    (
      await app.inject({ method: "GET", url: "/game-factory" })
    ).json<FactoryState>();
  return { root, data, list, post, imported };
}

it("rejects execution overrides, invalid settings, and an unconfigured executor", async () => {
  const { post, list } = await fixture();
  for (const edit of [
    { config: "paid.json" },
    { engine: "auto" },
    { route: { genre: "unknown", rendering: "2D", locale: "en" } },
    { route: { genre: "cardPuzzle", rendering: "4D", locale: "en" } },
    {
      route: {
        genre: "cardPuzzle",
        rendering: "3D",
        locale: "en",
        script: "x",
      },
    },
    {
      engine: "godot",
      route: { genre: "cardPuzzle", rendering: "3D", locale: "en" },
    },
    { retries: 4 },
    { seed: -1 },
    { waves: 1.5 },
    { title: " " },
    { title: "<script>" },
    { ai: { enabled: true } },
  ])
    expect((await post("", { ...brief, ...edit })).statusCode).toBe(400);
  expect((await post()).statusCode).toBe(409);
  expect(await list()).toEqual({ available: false, runs: [] });
});

it.each(factoryGenres)(
  "keeps %s settings through interruption and retry",
  async (genre) => {
    const { post, list } = await fixture();
    vi.spyOn(cli, "factoryAvailable").mockResolvedValue(true);
    const execute = vi
      .spyOn(cli, "executeFactory")
      .mockRejectedValue(new cli.FactoryBlocked("Missing browser"));
    const route = { genre, rendering: "2.5D", locale: "zh-CN" };
    const response = await post("", { ...brief, route });
    expect(response.statusCode).toBe(202);
    const { id } = response.json<FactoryRun>();
    await expect
      .poll(async () => (await list()).runs[0]?.status)
      .toBe("blocked");
    expect((await post("/" + id + "/resume", {})).statusCode).toBe(202);
    await expect
      .poll(async () => (await list()).runs[0]?.status)
      .toBe("blocked");
    expect(execute.mock.calls[1]?.[2]).toMatchObject({ id, route });
    expect(execute.mock.calls[1]?.[3]).toBe(true);
  },
);

it("pauses only the active run and retains completed checkpoints", async () => {
  const { post, list } = await fixture();
  vi.spyOn(cli, "factoryAvailable").mockResolvedValue(true);
  vi.spyOn(cli, "executeFactory").mockImplementation(
    async (_, __, run, ___, signal) => {
      run.stages.spec = "succeeded";
      run.stages.tasks = "running";
      return new Promise<string>((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    },
  );
  const { id } = (await post()).json<FactoryRun>();
  await expect
    .poll(async () => (await list()).runs[0]?.stages.tasks)
    .toBe("running");
  expect((await post("/different/pause", {})).statusCode).toBe(409);
  const paused = (await post("/" + id + "/pause", {})).json<FactoryRun>();
  expect(paused.status).toBe("interrupted");
  expect(paused.stages).toEqual({ spec: "succeeded" });
  expect((await list()).runs).toEqual([paused]);
  expect((await post("/" + id + "/import", {})).statusCode).toBe(409);
});

it("preserves unreadable and future records, and recovers an interrupted run by its original id", async () => {
  const { data, post, list, imported } = await fixture();
  vi.spyOn(cli, "factoryAvailable").mockResolvedValue(true);
  const execute = vi
    .spyOn(cli, "executeFactory")
    .mockRejectedValue(new cli.FactoryBlocked("Missing engine"));
  await mkdir(data);
  const id = "omg_" + "a".repeat(32);
  const file = path.join(data, id + ".json");
  for (const text of ["{", '{"version":2}', '{"version":1,"run":{}}']) {
    await writeFile(file, text);
    expect((await post("/" + id + "/resume", {})).statusCode).toBe(409);
    expect(await readFile(file, "utf8")).toBe(text);
  }
  expect(execute).not.toHaveBeenCalled();
  const run = {
    ...brief,
    id,
    createdAt: new Date().toISOString(),
    status: "running",
    stages: {},
    assets: [],
  };
  await writeFile(file, JSON.stringify({ version: 1, run }));
  expect((await list()).runs[0]?.status).toBe("interrupted");
  expect((await post("/" + id + "/resume", {})).statusCode).toBe(202);
  await expect.poll(async () => (await list()).runs[0]?.status).toBe("blocked");
  expect(execute.mock.calls[0]?.[2]).toMatchObject({ ...brief, id });
  expect(execute.mock.calls[0]?.[3]).toBe(true);
  expect((await post("/" + id + "/import", {})).statusCode).toBe(409);
  expect(imported).not.toHaveBeenCalled();
});

// Supply a synthetic CLI result while exercising real checkpoint, GLB, budget
// and import checks. Public tests never depend on a private Python checkout.
async function build(root: string, run: FactoryRun, credits = 0) {
  const folder = path.join(root, "runs", run.id);
  const zip = Buffer.from("local archive");
  const model = await model3DFixture();
  const origin = "original_local_procedural";
  const outputs: Record<string, Record<string, unknown>> = {
    spec: { "spec/game_spec.json": {} },
    tasks: {
      "tasks/budget.json": {
        schema_version: 1,
        llm_enabled: false,
        asset_provider: "procedural",
        tripo_approved_credits: credits,
        paid_retries: 0,
      },
    },
    assets: {
      "assets/manifest.json": {
        schema_version: 1,
        provider: origin,
        credits_consumed: 0,
        assets: [
          {
            id: "tent",
            path: "tent.glb",
            origin,
            credits_consumed: 0,
            tripo_task_id: null,
            sha256: sha(model),
            triangles: 1,
          },
        ],
      },
      "assets/qc/tent.json": { technical_pass: true },
      "assets/models/tent.glb": model,
    },
    build: { "build/index.html": Buffer.from("game") },
    qa: {
      "qa/report.json": {
        engine: run.engine,
        passed: true,
        checks: [{ passed: true }],
      },
    },
    package: { "dist/game.zip": zip },
    report: {
      "report/summary.json": {
        schema_version: 1,
        engine: run.engine,
        project_id: run.id,
        code_provider: "builtin",
        tripo_calls: 0,
        tripo_credits_consumed: 0,
        published: false,
        qa_passed: true,
        package_sha256: sha(zip),
      },
    },
  };
  const stages: Record<string, unknown> = {};
  for (const key of factoryStages) {
    const items = [];
    for (const [name, content] of Object.entries(outputs[key]!)) {
      const bytes = Buffer.isBuffer(content)
        ? content
        : Buffer.from(JSON.stringify(content));
      const file = path.join(folder, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
      items.push({ path: name, bytes: bytes.length, sha256: sha(bytes) });
    }
    stages[key] = { status: "succeeded", outputs: items };
    run.stages[key] = "succeeded";
  }
  await writeFile(
    path.join(folder, "state.json"),
    JSON.stringify({
      schema_version: 1,
      brief_id: run.id,
      engine: run.engine,
      status: "succeeded",
      input_fingerprint: fingerprint,
      stages,
    }),
  );
  return fingerprint;
}

it("serializes builds and rechecks pinned evidence, model bytes and offline limits", async () => {
  const { root, post, list, imported } = await fixture();
  vi.spyOn(cli, "factoryAvailable").mockResolvedValue(true);
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(cli, "executeFactory").mockImplementation(
    async (folder, _, run, resume) => {
      await ready;
      return build(folder, run, resume ? 1 : 0);
    },
  );
  const started = (await post()).json<FactoryRun>();
  expect(started.status).toBe("running");
  try {
    expect((await post()).statusCode).toBe(409);
    expect((await post("/" + started.id + "/import", {})).statusCode).toBe(409);
  } finally {
    release();
  }
  const latest = async () => (await list()).runs[0];
  await expect.poll(async () => (await latest())?.status).toBe("succeeded");
  expect((await latest())?.assets[0]).toMatchObject({
    name: "tent.glb",
    triangles: 1,
  });
  const folder = path.join(root, "runs", started.id);
  const model = path.join(folder, "assets/models/tent.glb");
  const original = await readFile(model);
  await writeFile(model, "wrong");
  const load = () => post("/" + started.id + "/import", {});
  expect((await load()).json().error).toMatch(/output changed/);
  await writeFile(model, original);
  await writeFile(path.join(folder, "state.json"), " ", { flag: "a" });
  expect((await load()).json().error).toMatch(/state changed/);
  expect(imported).not.toHaveBeenCalled();
  expect((await post("/" + started.id + "/resume", {})).statusCode).toBe(202);
  await expect.poll(async () => (await latest())?.status).toBe("failed");
  expect((await latest())?.error).toMatch(/budget/);
  expect((await load()).statusCode).toBe(409);
});
