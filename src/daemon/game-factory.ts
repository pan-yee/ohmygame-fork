import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  factoryStages,
  factoryGenres,
  type FactoryBrief,
  type FactoryRun,
  type FactoryState,
} from "../shared/game-factory.js";
import type { ProjectState, ProductionRoute } from "../shared/contracts.js";
import { writeAtomically } from "./checkpoint-objects.js";
import {
  executeFactory,
  FactoryBlocked,
  factoryAvailable,
} from "./game-factory-cli.js";
import { verifiedFactoryOutput } from "./game-factory-output.js";

const idPattern = /^omg_[0-9a-f]{32}$/;
const hash = Type.String({ pattern: "^[a-f0-9]{64}$" });
const brief = Type.Object(
  {
    route: Type.Optional(
      Type.Object(
        {
          genre: Type.Union(factoryGenres.map((g) => Type.Literal(g))),
          rendering: Type.Union(
            ["2D", "2.5D", "3D"].map((v) => Type.Literal(v)),
          ),
          targetEngine: Type.Optional(
            Type.String({ minLength: 1, maxLength: 64 }),
          ),
          locale: Type.Union([Type.Literal("en"), Type.Literal("zh-CN")]),
        },
        { additionalProperties: false },
      ),
    ),
    title: Type.String({
      minLength: 1,
      maxLength: 60,
      pattern: "^[^<>\\x00-\\x1f]+$",
    }),
    engine: Type.Union([Type.Literal("godot"), Type.Literal("webgl")]),
    seed: Type.Integer({ minimum: 0, maximum: 2147483647 }),
    waves: Type.Integer({ minimum: 1, maximum: 20 }),
    retries: Type.Integer({ minimum: 0, maximum: 3 }),
  },
  { additionalProperties: false },
);
const stageState = Type.Union(
  ["running", "failed", "blocked", "cached", "succeeded"].map((s) =>
    Type.Literal(s),
  ),
);
const stored = Type.Object(
  {
    version: Type.Literal(1),
    receipt: Type.Optional(hash),
    run: Type.Object(
      {
        ...brief.properties,
        id: Type.String({ pattern: idPattern.source }),
        createdAt: Type.String(),
        status: Type.Union(
          ["running", "failed", "blocked", "interrupted", "succeeded"].map(
            (s) => Type.Literal(s),
          ),
        ),
        stages: Type.Object(
          Object.fromEntries(
            factoryStages.map((name) => [name, Type.Optional(stageState)]),
          ),
          { additionalProperties: false },
        ),
        error: Type.Optional(Type.String()),
        packagePath: Type.Optional(Type.String()),
        assets: Type.Array(
          Type.Object({
            name: Type.String(),
            sha256: hash,
            triangles: Type.Integer(),
            bytes: Type.Integer(),
          }),
        ),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

type Entry = { version: 1; run: FactoryRun; receipt?: string };
type ImportProject = (
  run: FactoryRun,
  files: ReadonlyMap<string, Buffer>,
  production?: ProductionRoute,
  autoName?: boolean,
) => Promise<ProjectState>;

export function registerGameFactoryRoutes(
  app: FastifyInstance,
  directory: string,
  importProject: ImportProject,
  root = process.env.OHMYGAME_FACTORY_ROOT ?? "",
) {
  const data = path.join(directory, "game-factory");
  const filename = (id: string) => path.join(data, id + ".json");
  const save = (entry: Entry) =>
    writeAtomically(data, filename(entry.run.id), JSON.stringify(entry));
  let controller: AbortController | undefined;
  let active: FactoryRun | undefined;
  let task: Promise<void> | undefined;
  let busy = false;

  async function read(id: string): Promise<Entry> {
    if (!idPattern.test(id)) throw new Error("Invalid Game Factory run ID.");
    const entry = JSON.parse(await readFile(filename(id), "utf8"));
    if (
      !Check(stored, entry) ||
      entry.run.id !== id ||
      (entry.run.route && entry.run.engine !== "webgl")
    )
      throw new Error(
        "Unsupported or damaged Game Factory record. The file has been preserved.",
      );
    return entry as Entry;
  }

  app.get("/game-factory", async (): Promise<FactoryState> => {
    // A run can finish while older entries are being read. Keep this poll
    // consistent so the client won't stop polling just before the final save.
    const running = active && structuredClone(active);
    const names = await readdir(data).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const runs: FactoryRun[] = [];
    for (const name of names) {
      if (!name.endsWith(".json") || !idPattern.test(name.slice(0, -5)))
        continue;
      const id = name.slice(0, -5);
      if (running?.id === id) continue;
      try {
        const { run } = await read(id);
        if (run.status === "running") run.status = "interrupted";
        runs.push(run);
      } catch (err) {
        app.log.warn({ err, id }, "Skipped unreadable Game Factory run");
      }
    }
    runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (running) runs.unshift(running);
    return { available: await factoryAvailable(root), runs };
  });

  async function execute(
    run: FactoryRun,
    resume: boolean,
    signal: AbortSignal,
  ) {
    let receipt: string | undefined;
    try {
      const factory = await realpath(root);
      const fingerprint = await executeFactory(
        factory,
        data,
        run,
        resume,
        signal,
      );
      const output = await verifiedFactoryOutput(factory, run, { fingerprint });
      signal.throwIfAborted();
      receipt = output.receipt;
      for (const name of factoryStages)
        if (run.stages[name] !== "cached") run.stages[name] = "succeeded";
      run.assets = output.assets;
      run.packagePath = output.packagePath;
      run.status = "succeeded";
    } catch (error) {
      run.status = signal.aborted
        ? "interrupted"
        : error instanceof FactoryBlocked
          ? "blocked"
          : "failed";
      for (const name of factoryStages) {
        if (run.stages[name] !== "running") continue;
        if (signal.aborted) delete run.stages[name];
        else run.stages[name] = run.status === "blocked" ? "blocked" : "failed";
      }
      if (!signal.aborted)
        run.error = error instanceof Error ? error.message : String(error);
    }
    await save({ version: 1, run, receipt });
  }

  // Reserve synchronously, before reading history or writing the first record.
  // Keep the UI responsive while the CLI runs, including across dialog closes.
  async function start(input: FactoryBrief | string) {
    if (busy || active) throw new Error("Game Factory is busy.");
    busy = true;
    try {
      if (!(await factoryAvailable(root)))
        throw new Error(
          "Set up Game Factory and its Python environment first.",
        );
      const source =
        typeof input === "string"
          ? (await read(input)).run
          : {
              ...input,
              id: "omg_" + randomUUID().replaceAll("-", ""),
              createdAt: new Date().toISOString(),
            };
      const { id, createdAt, title, engine, seed, waves, retries } = source;
      const run: FactoryRun = {
        id,
        createdAt,
        title: title.trim(),
        ...(source.route && { route: source.route }),
        engine,
        seed,
        waves,
        retries,
        status: "running",
        stages: {},
        assets: [],
      };
      await mkdir(data, { recursive: true });
      await save({ version: 1, run });
      active = run;
      controller = new AbortController();
      task = execute(run, typeof input === "string", controller.signal)
        .catch((err) =>
          app.log.error({ err, id }, "Cannot save Game Factory result"),
        )
        .finally(() => {
          active = undefined;
          controller = undefined;
        });
      return structuredClone(run);
    } finally {
      busy = false;
    }
  }

  app.addHook("onClose", async () => {
    controller?.abort();
    await task;
  });

  const conflict = (error: unknown) => ({
    error: error instanceof Error ? error.message : String(error),
  });
  app.post("/game-factory", async (request, reply) => {
    if (
      !Check(brief, request.body) ||
      !request.body.title.trim() ||
      (request.body.route && request.body.engine !== "webgl")
    )
      return reply.code(400).send({ error: "Invalid game settings." });
    try {
      return reply.code(202).send(await start(request.body));
    } catch (error) {
      return reply.code(409).send(conflict(error));
    }
  });

  const action = { schema: { body: { type: "object", maxProperties: 0 } } };
  app.post<{ Params: { id: string } }>(
    "/game-factory/:id/pause",
    action,
    async (request, reply) => {
      const run = active;
      if (!run || run.id !== request.params.id || run.status !== "running")
        return reply
          .code(409)
          .send({ error: "Game Factory run is no longer active." });
      controller?.abort();
      await task;
      return run;
    },
  );
  app.post<{ Params: { id: string } }>(
    "/game-factory/:id/resume",
    action,
    async (request, reply) => {
      try {
        return reply.code(202).send(await start(request.params.id));
      } catch (error) {
        return reply.code(409).send(conflict(error));
      }
    },
  );

  // Old clients can still explicitly import a standalone release. The unified
  // route binds its target engine and idea to the verified genre and camera.
  const handoff = Type.Object(
    {
      engine: Type.String({ minLength: 1, maxLength: 64 }),
      idea: Type.String({ maxLength: 100000 }),
    },
    { additionalProperties: false },
  );
  app.post<{ Params: { id: string } }>(
    "/game-factory/:id/import",
    async (request, reply) => {
      const input = request.body;
      const standalone = Type.Object(
        { autoName: Type.Optional(Type.Boolean()) },
        { additionalProperties: false },
      );
      if (!Check(standalone, input) && !Check(handoff, input))
        return reply.code(400).send({ error: "Invalid production request." });
      if (busy || active?.id === request.params.id)
        return reply.code(409).send({ error: "Game Factory is busy." });
      busy = true;
      try {
        const { run, receipt } = await read(request.params.id);
        if (
          run.status !== "succeeded" ||
          !receipt ||
          !(await factoryAvailable(root))
        )
          throw new Error("A verified Game Factory run is required.");
        const { files, assets } = await verifiedFactoryOutput(
          await realpath(root),
          run,
          { receipt },
        );
        let production: ProductionRoute | undefined;
        if (Check(handoff, input)) {
          if (run.engine !== "webgl")
            throw new Error("A web route requires a web build.");
          if (
            run.route?.targetEngine &&
            input.engine !== run.route.targetEngine
          )
            throw new Error("Resume with the original engine.");
          production = {
            genre: run.route?.genre ?? "towerDefense",
            rendering: run.route?.rendering ?? "3D",
            engine: input.engine,
            idea: input.idea.trim(),
          };
        }
        const verified = { ...run, assets };
        return reply
          .code(201)
          .send(
            production
              ? await importProject(verified, files, production)
              : Check(standalone, input) && input.autoName
                ? await importProject(verified, files, undefined, true)
                : await importProject(verified, files),
          );
      } catch (error) {
        return reply.code(409).send(conflict(error));
      } finally {
        busy = false;
      }
    },
  );
}
