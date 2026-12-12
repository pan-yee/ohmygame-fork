/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import path from "node:path";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite";
import { parseChangelog } from "./src/shared/changelog.js";
import { canvasValidatorPlugin } from "./scripts/canvas-validator-plugin.js";

const packageJson = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};
// Release builds upload hidden source maps to Sentry and delete them, so packages never ship them.
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __APP_CHANGELOG__: JSON.stringify(parseChangelog(readFileSync(new URL("./CHANGELOG.md", import.meta.url), "utf8"))),
  },
  // Workspace packages resolve to their TypeScript sources in development and tests.
  resolve: { conditions: ["ohmygame-source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["ohmygame-source", ...defaultServerConditions] } },
  plugins: [
    canvasValidatorPlugin(),
    react(),
    {
      name: "local-factory-bridge",
      apply: "serve",
      async configureServer({ config }) {
        // A studio opened before the upgrade can keep managing its own projects.
        if (config.env.VITE_LOCAL_FACTORY_BRIDGE !== "1" || config.server.port !== 43120) return;
        const target = "http://127.0.0.1:43111";
        const probe = (url: string) => fetch(url, { signal: AbortSignal.timeout(1500) });
        const api = await probe("http://127.0.0.1:43110/game-factory").catch(() => undefined);
        if (api?.status !== 404) return;
        const bridge = await probe(target + "/health").then((r) => r.json()).catch(() => undefined);
        if (bridge?.service !== "ohmygame-local-factory") return;
        config.server.proxy = {
          "/api/game-factory": { target, rewrite: (path) => path.replace(/^\/api/, "") },
          ...config.server.proxy,
        };
      },
    },
    sentryAuthToken
      ? sentryVitePlugin({
          org: "whitetower-hk-limited",
          project: "ohmygame",
          authToken: sentryAuthToken,
          telemetry: false,
          // Matches the release @sentry/electron reports by default.
          release: { name: `${packageJson.name}@${packageJson.version}`, inject: false },
          sourcemaps: { filesToDeleteAfterUpload: ["dist/renderer/**/*.map"] },
        })
      : undefined,
  ],
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    sourcemap: sentryAuthToken ? "hidden" : false,
    rolldownOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        webGameHost: path.resolve(import.meta.dirname, "web-game-host.html"),
        gameRecorder: path.resolve(import.meta.dirname, "game-recorder.html"),
      },
    },
  },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/provider-environment.ts", "test/dom-environment.ts"],
    // Real compiler builds and grammar initialization need bounded parallelism on Bun.
    maxWorkers: 4,
    // Playable build tests run real esbuild/vite builds and exceed the 5s default under parallel load.
    testTimeout: 30_000,
    // Polls that wait for spawned processes need more than the 1s default under parallel load.
    expect: { poll: { timeout: 10_000 } },
  },
  optimizeDeps: {
    // Only a lazy import reaches model-viewer, so the startup scan misses it and the mid-session re-optimize can leave the dev server answering 504.
    include: ["@google/model-viewer"],
  },
  server: {
    strictPort: true,
    watch: { ignored: ["**/.data/**", "**/dist/**"] },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:43110",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
