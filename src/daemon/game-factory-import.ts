import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectState } from "../shared/contracts.js";
import type { FactoryRun } from "../shared/game-factory.js";
import { PLUGIN_PROJECT_KINDS } from "../shared/project-runtime.js";
import type { PluginServices } from "./plugin-services.js";
import { registerProjectAsset } from "./project-assets.js";
import { adoptTypedProject, projectKindAt } from "./project-types.js";
import type { ProjectManager } from "./projects.js";

const godotSources = [
  "project.godot",
  "main.tscn",
  "main.gd",
  "simulation.gd",
  "smoke.gd",
  "PLAY.txt",
  "game_config.json",
  "asset_manifest.json",
];
const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

// Match Game Factory's canonical JSON order for the Godot project digest.
function checkManifest(entries: unknown, files: ReadonlyMap<string, Buffer>) {
  const records = [...files.keys()].sort().map((name) => {
    const data = files.get(name)!;
    return { bytes: data.length, path: name, sha256: sha256(data) };
  });
  if (
    !Array.isArray(entries) ||
    entries.length !== records.length ||
    records.some(
      (record) =>
        !entries.some(
          (entry) =>
            entry?.path === record.path &&
            entry.bytes === record.bytes &&
            entry.sha256 === record.sha256,
        ),
    )
  )
    throw new Error("Factory files do not match the verified manifest.");
  return sha256(JSON.stringify(records));
}

/** Reconstruct the tested release from verified stage outputs. No archive,
 * manifest path, staging log or local configuration is extracted directly. */
function releaseFiles(run: FactoryRun, files: ReadonlyMap<string, Buffer>) {
  if (run.status !== "succeeded")
    throw new Error("Finish the factory run before importing.");
  function read(name: string) {
    const data = files.get(name);
    if (!data?.length) throw new Error(`Missing factory output: ${name}`);
    return data;
  }
  const report = read("qa/report.json");
  const qa = JSON.parse(report.toString("utf8"));
  const manifest = read("dist/release_manifest.json");
  const release = JSON.parse(manifest.toString("utf8"));
  if (
    qa?.passed !== true ||
    qa.engine !== run.engine ||
    release?.schema_version !== 1 ||
    release.project_id !== run.id ||
    release.engine !== run.engine
  )
    throw new Error(
      "The factory release needs a passing report for its engine.",
    );

  const output = new Map<string, Buffer>();
  for (const { name, bytes, sha256: digest } of run.assets) {
    if (
      !/^[a-z][a-z0-9_]{0,99}\.glb$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./.test(name) ||
      output.has("assets/" + name)
    )
      throw new Error("Invalid or duplicate factory model name.");
    const model = read(
      (run.engine === "godot"
        ? "qa/validated_project/assets/"
        : "assets/models/") + name,
    );
    if (model.length !== bytes || sha256(model) !== digest)
      throw new Error("Factory model has changed.");
    output.set("assets/" + name, model);
  }
  if (run.engine === "webgl") {
    const html = read("dist/index.html");
    if (release.entry !== "index.html" || sha256(html) !== qa.validated_sha256)
      throw new Error("The WebGL entry does not match the tested game.");
    output.set("index.html", html);
    output.set("asset_manifest.json", read("assets/manifest.json"));
  } else if (run.engine === "godot") {
    for (const name of godotSources)
      output.set(name, read("qa/validated_project/" + name));
    if (
      release.entry !== "project.godot" ||
      release.validated_sha256 !== qa.validated_sha256 ||
      checkManifest(qa.project_files, output) !== qa.validated_sha256
    )
      throw new Error("The Godot project does not match the tested game.");
  } else throw new Error("Unsupported factory engine.");
  output.set("qa_report.json", report);
  output.set("game_spec.json", read("spec/game_spec.json"));
  checkManifest(release.files, output);
  output.set("release_manifest.json", manifest);
  return output;
}

export async function importFactoryProject(
  projects: ProjectManager,
  services: PluginServices,
  run: FactoryRun,
  files: ReadonlyMap<string, Buffer>,
  autoName = false,
): Promise<ProjectState> {
  return withFactoryWorkspace(
    run,
    files,
    () => projects.createImportStaging(),
    async (folder) => {
      if (run.engine === "webgl")
        return projects.import(
          folder,
          {
            name: run.title,
            kind: "web-game",
          },
          { autoName },
        );

      const type = PLUGIN_PROJECT_KINDS["godot-game"];
      await adoptTypedProject({ folder, type, services });
      const selected = await projectKindAt(folder, services);
      if (selected?.pluginType?.id !== type)
        throw new Error("Enable the Godot plugin before importing.");
      return projects.import(
        folder,
        {
          name: run.title,
          type: selected.kind,
          pluginType: selected.pluginType,
        },
        { autoName },
      );
    },
  );
}

/** Give the importer a temporary project containing only the validated release. */
export async function withFactoryWorkspace<T>(
  run: FactoryRun,
  files: ReadonlyMap<string, Buffer>,
  createStaging: () => Promise<string>,
  consume: (folder: string) => Promise<T>,
): Promise<T> {
  const output = releaseFiles(run, files);
  const folder = await createStaging();
  try {
    await mkdir(path.join(folder, "assets"));
    for (const [name, bytes] of output)
      await writeFile(path.join(folder, name), bytes, { flag: "wx" });
    for (const { name, triangles } of run.assets) {
      // The template reads the original GLBs with FileAccess. Godot's
      // default scene importer leaves the raw bytes out of Web exports.
      if (run.engine === "godot")
        await writeFile(
          path.join(folder, "assets", name + ".import"),
          '[remap]\n\nimporter="keep"\n',
          { flag: "wx" },
        );
      await registerProjectAsset(folder, {
        name,
        path: "assets/" + name,
        origin: "generated",
        purpose: "asset",
        model3d: { triangles },
      });
    }
    return await consume(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
