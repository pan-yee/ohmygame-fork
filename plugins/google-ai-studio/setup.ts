/**
 * Non-intrusive setup script for the Google AI Studio (Gemini All-in-One) plugin.
 * Installs the plugin into OhMyGame's plugin store without modifying any OhMyGame source files.
 *
 * Usage:
 *   node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts
 *   node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --desktop
 *   node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --api-key AIza...
 *   node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --keep-existing-defaults
 *   node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --uninstall
 */
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PluginServices } from "../../src/daemon/plugin-services.js";
import { ProviderModelSettingsStore } from "../../src/daemon/provider-model-settings.js";
import { pluginModelProviderId } from "../../src/daemon/plugin-model-providers.js";

const PLUGIN_ID = "pan-yee/google-ai-studio";
const PROVIDER_ID = pluginModelProviderId(PLUGIN_ID, "google-ai-studio");

const pluginSourceDir = path.resolve(import.meta.dirname);
const repoRoot = path.resolve(pluginSourceDir, "../..");

function parseArgs(argv: string[]) {
  let uninstall = false;
  let desktop = false;
  let keepExistingDefaults = false;
  let dataDir: string | undefined;
  let apiKey: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--uninstall") uninstall = true;
    else if (arg === "--desktop") desktop = true;
    else if (arg === "--keep-existing-defaults") keepExistingDefaults = true;
    else if (arg === "--data-dir" && argv[i + 1]) dataDir = path.resolve(argv[++i]!);
    else if (arg === "--api-key" && argv[i + 1]) apiKey = argv[++i]!.trim();
  }
  if (!dataDir) {
    if (desktop) {
      dataDir =
        process.platform === "win32"
          ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "OhMyGame", "data")
          : process.platform === "darwin"
            ? path.join(os.homedir(), "Library", "Application Support", "OhMyGame", "data")
            : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "OhMyGame", "data");
    } else {
      dataDir = process.env.OHMYGAME_DATA_DIR ?? path.join(repoRoot, ".data");
    }
  }
  return { uninstall, dataDir, apiKey, keepExistingDefaults };
}

const { uninstall, dataDir, apiKey, keepExistingDefaults } = parseArgs(process.argv.slice(2));
const piDir = process.env.PI_CODING_AGENT_DIR ?? path.join(dataDir, "pi-agent");

await mkdir(dataDir, { recursive: true });

const pluginServices = new PluginServices({
  directory: path.join(dataDir, "plugin-store"),
  projectDirectories: async () => [],
});
const providerSettings = new ProviderModelSettingsStore(dataDir, piDir);

try {
  await Promise.all([pluginServices.ready(), providerSettings.load()]);

  if (uninstall) {
    for (const entry of pluginServices.index.versions(PLUGIN_ID)) {
      await pluginServices.uninstall(entry.id, entry.version);
    }
    if (providerSettings.defaultImageModel()?.provider === PROVIDER_ID) {
      await providerSettings.setDefaultMediaModel("image", undefined);
    }
    if (providerSettings.defaultVideoModel()?.provider === PROVIDER_ID) {
      await providerSettings.setDefaultMediaModel("video", undefined);
    }
    if (providerSettings.defaultMediaModel("speech")?.provider === PROVIDER_ID) {
      await providerSettings.setDefaultMediaModel("speech", undefined);
    }
    if (providerSettings.defaultMediaModel("music")?.provider === PROVIDER_ID) {
      await providerSettings.setDefaultMediaModel("music", undefined);
    }
    console.log(`Uninstalled ${PLUGIN_ID} from ${dataDir}.`);
  } else {
    const entry = await pluginServices.installManaged(pluginSourceDir, {
      consent: true,
      enableEverywhere: true,
    });
    await pluginServices.setEveryProject(entry.id, true);

    if (apiKey) {
      await pluginServices.configure(entry.id, { apiKey });
    }

    // Prioritize Google AI Studio for image (Nano Banana 3), video, speech, and music by default.
    if (!keepExistingDefaults || !providerSettings.defaultImageModel()) {
      await providerSettings.setDefaultMediaModel("image", {
        provider: PROVIDER_ID,
        id: "gemini-nano-banana-3",
      });
    }
    if (!keepExistingDefaults || !providerSettings.defaultVideoModel()) {
      await providerSettings.setDefaultMediaModel("video", {
        provider: PROVIDER_ID,
        id: "gemini-omni-1.2-flash",
      });
    }
    if (!keepExistingDefaults || !providerSettings.defaultMediaModel("speech")) {
      await providerSettings.setDefaultMediaModel("speech", {
        provider: PROVIDER_ID,
        id: "gemini-3.8-flash-tts",
      });
    }
    if (!keepExistingDefaults || !providerSettings.defaultMediaModel("music")) {
      await providerSettings.setDefaultMediaModel("music", {
        provider: PROVIDER_ID,
        id: "lyria-3.5",
      });
    }

    console.log(
      JSON.stringify(
        {
          dataDir,
          plugin: `${entry.id}@${entry.version}`,
          providerId: PROVIDER_ID,
          apiKeyConfigured: Boolean(apiKey),
          defaults: {
            image: providerSettings.defaultImageModel() ?? null,
            video: providerSettings.defaultVideoModel() ?? null,
            speech: providerSettings.defaultMediaModel("speech") ?? null,
            music: providerSettings.defaultMediaModel("music") ?? null,
          },
        },
        null,
        2,
      ),
    );
  }
} finally {
  await pluginServices.close();
}
