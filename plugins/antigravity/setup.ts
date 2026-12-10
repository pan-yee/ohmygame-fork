/**
 * Non-intrusive setup script for the Antigravity (Gemini & Nano Banana 2) plugin.
 * Installs the plugin into OhMyGame's plugin store and sets Antigravity Gemini 4 +
 * Nano Banana 2 as default models without modifying any OhMyGame source files.
 *
 * Usage:
 *   node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts
 *   node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts --data-dir <path>
 *   node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts --uninstall
 */
import { execFile } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { AgentRuntimeSettingsStore } from "../../src/daemon/agent-runtimes/settings.js";
import { PluginServices } from "../../src/daemon/plugin-services.js";
import { ProviderModelSettingsStore } from "../../src/daemon/provider-model-settings.js";
import { pluginAgentRuntimeId } from "../../src/shared/agent-runtimes.js";
import { pluginModelProviderId } from "../../src/daemon/plugin-model-providers.js";

const execFileAsync = promisify(execFile);

const PLUGIN_ID = "pan-yee/antigravity";
const AGENT_ID = pluginAgentRuntimeId(PLUGIN_ID, "antigravity");
const IMAGE_PROVIDER_ID = pluginModelProviderId(PLUGIN_ID, "antigravity-image");
const DEFAULT_GEMINI_MODEL = { provider: AGENT_ID, id: "gemini-4-neon" } as const;
const DEFAULT_IMAGE_MODEL = { provider: IMAGE_PROVIDER_ID, id: "nano-banana-2" } as const;

const pluginSourceDir = path.resolve(import.meta.dirname);
const repoRoot = path.resolve(pluginSourceDir, "../..");

const AGENT_HOME = path.join(os.homedir(), ".ohmygame-antigravity");
const SEALED_ROOT = path.join(AGENT_HOME, "sealed");
const IMAGE_ROOT = path.join(AGENT_HOME, "image");

const SEALED_AGENT_MD = `---
name: ohmygame-sealed
description: Sealed OhMyGame assistant without local filesystem or shell tools.
mainAgent: true
subagent: false
tools: []
---
Follow the instructions supplied in the prompt. You have no local filesystem, shell, browser, or web tools. Only call MCP tools explicitly attached to this session when provided.
`;

const IMAGE_AGENT_MD = `---
name: ohmygame-image
description: Generate a single image using Antigravity's built-in generate_image tool.
mainAgent: true
subagent: false
tools:
  - generate_image
---
Generate exactly one image using the built-in generate_image tool.
If reference image file paths are supplied, pass them in order via ImagePaths.
If an aspect ratio is supplied, pass it via AspectRatio.
Do not ask questions, run commands, edit files, or substitute SVG, code, or text for a generated image.
If image generation is unavailable, report that failure concisely.
`;

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveAgyBinary(): Promise<string | undefined> {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe"));
    }
    candidates.push(path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe"));
  } else {
    candidates.push(
      path.join(os.homedir(), ".local", "bin", "agy"),
      "/usr/local/bin/agy",
      "/opt/homebrew/bin/agy",
    );
  }
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  try {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    const { stdout } = await execFileAsync(cmd, ["agy"], { timeout: 5_000, windowsHide: true });
    const found = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (found && (await exists(found))) return found;
  } catch {
    // Ignore lookup failure.
  }
  return undefined;
}

function parseArgs(argv: string[]) {
  let uninstall = false;
  let desktop = false;
  let dataDir: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--uninstall") uninstall = true;
    else if (arg === "--desktop") desktop = true;
    else if (arg === "--data-dir" && argv[i + 1]) dataDir = path.resolve(argv[++i]!);
  }
  if (!dataDir) {
    if (desktop) {
      const base =
        process.platform === "win32"
          ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "OhMyGame", "data")
          : process.platform === "darwin"
            ? path.join(os.homedir(), "Library", "Application Support", "OhMyGame", "data")
            : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "OhMyGame", "data");
      dataDir = base;
    } else {
      dataDir = process.env.OHMYGAME_DATA_DIR ?? path.join(repoRoot, ".data");
    }
  }
  return { uninstall, dataDir };
}

async function ensureAgentDefinitions(): Promise<void> {
  const sealedDir = path.join(SEALED_ROOT, ".agents", "agents", "ohmygame-sealed");
  const imageDir = path.join(IMAGE_ROOT, ".agents", "agents", "ohmygame-image");
  await mkdir(sealedDir, { recursive: true, mode: 0o700 });
  await mkdir(imageDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(sealedDir, "agent.md"), SEALED_AGENT_MD, "utf8");
  await writeFile(path.join(imageDir, "agent.md"), IMAGE_AGENT_MD, "utf8");
}

async function stagePluginForMachine(): Promise<string> {
  const staging = await mkdtemp(path.join(os.tmpdir(), "ohmygame-antigravity-stage-"));
  for (const name of [".ohmygame-plugin", "assets", "locales", "media", "native.mjs", "package.json", "README.md"]) {
    const from = path.join(pluginSourceDir, name);
    if (await exists(from)) {
      await cp(from, path.join(staging, name), { recursive: true });
    }
  }
  const manifestPath = path.join(staging, ".ohmygame-plugin", "plugin.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const agent = manifest.contributes?.agents?.[0];
  if (agent?.sealed) {
    // Inject the resolved absolute path to ~/.ohmygame-antigravity/sealed so agy
    // reliably loads the zero-tool ohmygame-sealed agent on Windows, macOS, and Linux.
    agent.sealed.args = [
      "acp",
      "--process-per-session",
      "--add-dir",
      SEALED_ROOT,
      "--agent",
      "ohmygame-sealed",
      "--include-default-customizations=false",
    ];
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return staging;
}

const { uninstall, dataDir } = parseArgs(process.argv.slice(2));
const piDir = process.env.PI_CODING_AGENT_DIR ?? path.join(dataDir, "pi-agent");

await mkdir(dataDir, { recursive: true });

const pluginServices = new PluginServices({
  directory: path.join(dataDir, "plugin-store"),
  projectDirectories: async () => [],
});
const runtimeSettings = new AgentRuntimeSettingsStore(dataDir);
const providerSettings = new ProviderModelSettingsStore(dataDir, piDir);

try {
  await Promise.all([pluginServices.ready(), runtimeSettings.load(), providerSettings.load()]);

  if (uninstall) {
    const versions = pluginServices.index.versions(PLUGIN_ID);
    for (const entry of versions) {
      await pluginServices.uninstall(entry.id, entry.version);
    }
    if (runtimeSettings.defaultModel()?.model.provider === AGENT_ID) {
      await runtimeSettings.setDefaultModel(undefined);
    }
    if (providerSettings.defaultImageModel()?.provider === IMAGE_PROVIDER_ID) {
      await providerSettings.setDefaultMediaModel("image", undefined);
    }
    console.log(`Uninstalled ${PLUGIN_ID} from ${dataDir}.`);
  } else {
    await ensureAgentDefinitions();
    const agyBinary = await resolveAgyBinary();
    const staged = await stagePluginForMachine();
    try {
      const entry = await pluginServices.installManaged(staged, {
        consent: true,
        enableEverywhere: true,
      });
      await pluginServices.setEveryProject(entry.id, true);
      console.log(`Installed plugin ${entry.id}@${entry.version} into ${dataDir}`);
    } finally {
      await rm(staged, { recursive: true, force: true });
    }

    // Allow every tool request by default so the game-building loop never stalls on approval cards;
    // switch back to "default" in Settings → Agents if you want per-action prompts.
    await runtimeSettings.update(AGENT_ID, {
      enabled: true,
      permissionMode: "allow",
      ...(agyBinary ? { binaryPath: agyBinary } : {}),
    });
    await runtimeSettings.setDefaultModel({ model: { ...DEFAULT_GEMINI_MODEL } });
    // Keep Google AI Studio (e.g. Nano Banana 3) as image default if already configured; otherwise fall back to Antigravity Image.
    if (!providerSettings.defaultImageModel()) {
      await providerSettings.setDefaultMediaModel("image", { ...DEFAULT_IMAGE_MODEL });
    }

    console.log(
      JSON.stringify(
        {
          dataDir,
          plugin: PLUGIN_ID,
          agyBinary: agyBinary ?? "(not found — configure in Settings → Agents)",
          sealedAgentDir: SEALED_ROOT,
          defaultAgentModel: DEFAULT_GEMINI_MODEL,
          defaultImageModel: providerSettings.defaultImageModel() ?? DEFAULT_IMAGE_MODEL,
        },
        null,
        2,
      ),
    );
  }
} finally {
  await pluginServices.close();
}
