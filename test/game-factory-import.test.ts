import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { importFactoryProject } from "../src/daemon/game-factory-import.js";
import { routeProduction } from "../src/daemon/route-production.js";
import { PluginServices } from "../src/daemon/plugin-services.js";
import { readProjectAssets } from "../src/daemon/project-assets.js";
import {
  ProjectManager,
  resolvePreviewWorkspace,
} from "../src/daemon/projects.js";
import type { FactoryRun } from "../src/shared/game-factory.js";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const json = (data: unknown) => Buffer.from(JSON.stringify(data));

async function fixture(engine: FactoryRun["engine"], bundled = false) {
  const directory = await mkdtemp(path.join(tmpdir(), "factory-import-"));
  const projects = new ProjectManager(directory);
  const services = new PluginServices({
    directory: path.join(directory, "plugins"),
    bundled: bundled
      ? path.resolve(".runtime/preinstalled-plugin-sources")
      : undefined,
  });
  onTestFinished(async () => {
    await services.close();
    await rm(directory, { force: true, recursive: true });
  });
  const files = new Map<string, Buffer>();
  const entries: { bytes: number; path: string; sha256: string }[] = [];
  const godot = engine === "godot";
  function add(
    name: string,
    bytes: Buffer,
    source = "qa/validated_project/" + name,
  ) {
    files.set(source, bytes);
    entries.push({ bytes: bytes.length, path: name, sha256: sha(bytes) });
  }
  const html = Buffer.from("<canvas></canvas>");
  if (godot) {
    for (const name of [
      "project.godot",
      "main.tscn",
      "simulation.gd",
      "main.gd",
      "smoke.gd",
      "PLAY.txt",
      "game_config.json",
    ])
      add(name, Buffer.from(name));
  } else add("index.html", html, "dist/index.html");
  add(
    "asset_manifest.json",
    json({ schema_version: 1 }),
    godot ? undefined : "assets/manifest.json",
  );
  const assets = ["camp_tent.glb", "supply_crate.glb", "watchtower.glb"].map(
    (name) => {
      const model = Buffer.from(name);
      add("assets/" + name, model, godot ? undefined : "assets/models/" + name);
      return { name, triangles: 10, bytes: model.length, sha256: sha(model) };
    },
  );
  const records = entries.toSorted((a, b) => (a.path < b.path ? -1 : 1));
  add(
    "qa_report.json",
    json({
      passed: true,
      engine,
      validated_sha256: godot ? sha(json(records)) : sha(html),
      project_files: godot ? records : undefined,
    }),
    "qa/report.json",
  );
  add("game_spec.json", json({ engine }), "spec/game_spec.json");
  files.set(
    "dist/release_manifest.json",
    json({
      engine,
      entry: godot ? "project.godot" : "index.html",
      project_id: "factory-run",
      validated_sha256: godot ? sha(json(records)) : undefined,
      schema_version: 1,
      files: entries,
    }),
  );
  const run: FactoryRun = {
    engine,
    title: "Camp",
    assets,
    id: "factory-run",
    status: "succeeded",
    createdAt: new Date().toISOString(),
    seed: 1,
    waves: 4,
    retries: 0,
    stages: {},
  };
  return {
    directory,
    files,
    projects,
    run,
    load: (autoName = false) =>
      importFactoryProject(projects, services, run, files, autoName),
  };
}

it("allows first-turn naming for new route ideas and respects manual renames", async () => {
  const { projects, load, run } = await fixture("webgl");
  expect((await load()).name).toBe(run.title);
  const project = await load(true);
  expect(project.nameSource).toBe("default");
  expect(
    (await projects.nameAutomatically(project.id, "Firefly Forest"))?.name,
  ).toBe("Firefly Forest");
  await projects.rename(project.id, "My forest");
  expect(
    await projects.nameAutomatically(project.id, "Late suggestion"),
  ).toBeUndefined();
  expect(project.name).toBe("My forest");
});

it("binds the tested rules and target to one managed project without granting approval", async () => {
  const { directory, run, load, projects } = await fixture("webgl");
  const production = routeProduction(process.cwd(), directory);
  run.route = {
    genre: "cardPuzzle",
    rendering: "2.5D",
    locale: "en",
    targetEngine: "Phaser",
  };
  const target = {
    genre: "cardPuzzle",
    rendering: "2.5D",
    engine: "Phaser",
    idea: "Make a maze",
  };
  const rules = { deck: [2, 1, 1, 2], turns: 4 };
  await expect(
    production.prepare({ ...target, genre: "miniatureWorld" }, run),
  ).rejects.toThrow(/match/);
  const prepare = await production.prepare(target, run, json({ rules }));
  const project = await load();
  await prepare(project);
  expect(projects.list()).toHaveLength(1);
  expect(await production.managed(project)).toMatchObject({
    genre: "cardPuzzle",
    engine: "Phaser",
  });
  const read = async (file: string) =>
    JSON.parse(await readFile(path.join(project.workspacePath, file), "utf8"));
  expect(await read("design/level-blueprint.json")).toMatchObject({
    ...target,
    rules,
    prototype: { id: run.id, requiresPort: true, approved: false },
  });
  expect(await read("data/level-01.json")).toEqual(rules);
  expect(await readdir(path.join(project.workspacePath, "starter"))).toContain(
    "factory-game.mjs",
  );
  await expect(production.requireApproval(project)).rejects.toThrow();
});

it("imports a fresh, previewable WebGL project with its tested models and report", async () => {
  const { load, projects, files } = await fixture("webgl");
  files.set("dist/game.zip", Buffer.from("not extracted"));
  files.set("dist/.env", Buffer.from("not imported"));
  const prior = await projects.create("Camp");
  const project = await load();
  expect(project.id).not.toBe(prior.id);
  expect(project).toMatchObject({
    name: "Camp",
    type: "web-game",
    origin: "imported",
  });
  expect(await resolvePreviewWorkspace(project)).toMatchObject({
    runnable: true,
    mode: "static",
  });
  const root = project.workspacePath;
  expect(await readFile(path.join(root, "qa_report.json"))).toEqual(
    files.get("qa/report.json"),
  );
  expect(await readFile(path.join(root, "assets/camp_tent.glb"))).toEqual(
    files.get("assets/models/camp_tent.glb"),
  );
  expect(Object.values((await readProjectAssets(root)).assets)).toContainEqual(
    expect.objectContaining({
      path: "assets/camp_tent.glb",
      model3d: { triangles: 10 },
    }),
  );
  expect(await readdir(root)).not.toContain(".env");
  expect(await readdir(root)).not.toContain("game.zip");
});

it("adopts the verified Godot sources through the installed engine plugin", async () => {
  const { load, files } = await fixture("godot", true);
  files.set("build/godot/main.gd", Buffer.from("not the validated script"));
  const project = await load();
  expect(project).toMatchObject({
    type: "godot-game",
    pluginType: { id: "ohmygame/godot:godot-game", preview: "web-build" },
  });
  expect(await readFile(path.join(project.workspacePath, "main.gd"))).toEqual(
    files.get("qa/validated_project/main.gd"),
  );
  expect(
    await readFile(
      path.join(project.workspacePath, "assets/camp_tent.glb.import"),
      "utf8",
    ),
  ).toContain('importer="keep"');
});

it("rejects untested, altered or unsafe outputs before registering a project", async () => {
  const { load, files, run, projects } = await fixture("webgl");
  run.status = "failed";
  await expect(load()).rejects.toThrow(/finish/i);
  run.status = "succeeded";
  files.set("dist/index.html", Buffer.from("edited"));
  await expect(load()).rejects.toThrow(/WebGL/);
  run.assets[0]!.name = "../escape.glb";
  await expect(load()).rejects.toThrow(/model name/);
  expect(projects.list()).toEqual([]);
});

it("cleans up when Godot is unavailable and refuses a changed QA snapshot", async () => {
  const { load, files, projects } = await fixture("godot");
  await expect(load()).rejects.toThrow(/godot/i);
  expect(await readdir(projects.storage)).toEqual([]);
  files.set("qa/validated_project/simulation.gd", Buffer.from("changed"));
  await expect(load()).rejects.toThrow(/manifest/);
  expect(projects.list()).toEqual([]);
});
