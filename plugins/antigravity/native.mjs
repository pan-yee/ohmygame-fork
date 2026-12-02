import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const BRIDGE_HOST = "127.0.0.1";
const BRIDGE_PORT = 43199;
const MAX_BODY_BYTES = 48 * 1024 * 1024;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_REFERENCES = 14;
const ACP_REQUEST_TIMEOUT_MS = 20_000;
const GENERATION_TIMEOUT_MS = 5 * 60_000;
const COMPLETED_JOB_TTL_MS = 10 * 60_000;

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

const ALLOWED_ASPECT_RATIOS = new Set([
  "1:1",
  "3:2",
  "2:3",
  "4:3",
  "3:4",
  "4:5",
  "5:4",
  "16:9",
  "9:16",
  "21:9",
]);

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

function inside(target, root) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function sniffImageType(bytes) {
  if (!bytes || bytes.length < 12) return undefined;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}

function cleanAgyEnv() {
  const env = { ...process.env };
  // Never let metered API keys override the user's Antigravity membership sign-in.
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  delete env.GOOGLE_GENERATIVE_AI_API_KEY;
  return env;
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveAgyBinary() {
  const candidates = [];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (local) candidates.push(path.join(local, "agy", "bin", "agy.exe"));
    candidates.push(path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe"));
  } else {
    candidates.push(
      path.join(os.homedir(), ".local", "bin", "agy"),
      "/usr/local/bin/agy",
      "/opt/homebrew/bin/agy",
    );
  }
  for (const candidate of candidates) {
    if (await fileExists(candidate)) return candidate;
  }
  try {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    const { stdout } = await execFileAsync(cmd, ["agy"], { timeout: 5_000, windowsHide: true });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (first && (await fileExists(first))) return first;
  } catch {
    // Fall through.
  }
  return undefined;
}

async function ensureAgentDefinitions() {
  const sealedDir = path.join(SEALED_ROOT, ".agents", "agents", "ohmygame-sealed");
  const imageDir = path.join(IMAGE_ROOT, ".agents", "agents", "ohmygame-image");
  await mkdir(sealedDir, { recursive: true, mode: 0o700 });
  await mkdir(imageDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(sealedDir, "agent.md"), SEALED_AGENT_MD, "utf8");
  await writeFile(path.join(imageDir, "agent.md"), IMAGE_AGENT_MD, "utf8");
}

function isGenerateImageCall(toolCall) {
  const name = typeof toolCall?.name === "string" ? toolCall.name : "";
  const title = typeof toolCall?.title === "string" ? toolCall.title : "";
  return name === "generate_image" || /\bgenerate_image\b/i.test(title);
}

function inlineImageFromToolUpdate(update) {
  if (!Array.isArray(update?.content)) return undefined;
  for (const raw of update.content) {
    const item = record(raw);
    const block = item?.type === "content" ? record(item.content) : item;
    if (block?.type !== "image" || typeof block.data !== "string" || !block.data) continue;
    if (
      block.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data)
    ) {
      continue;
    }
    const bytes = Buffer.from(block.data, "base64");
    const mediaType = sniffImageType(bytes);
    if (mediaType && bytes.length <= MAX_IMAGE_BYTES) return { bytes, mediaType };
  }
  return undefined;
}

async function readBrainImage(sessionId) {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return undefined;
  const realHome = await realpath(os.homedir()).catch(() => undefined);
  if (!realHome) return undefined;
  const brainRoot = path.join(realHome, ".gemini", "antigravity-cli", "brain");
  const realBrainRoot = await realpath(brainRoot).catch(() => undefined);
  if (!realBrainRoot) return undefined;
  const root = path.join(realBrainRoot, sessionId);
  const realRoot = await realpath(root).catch(() => undefined);
  if (!realRoot || path.relative(root, realRoot) !== "" || !inside(realRoot, realBrainRoot)) {
    return undefined;
  }
  const entries = await readdir(realRoot, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || !/\.(?:png|jpe?g|webp)$/i.test(entry.name)) continue;
    const resolved = await realpath(path.join(realRoot, entry.name)).catch(() => undefined);
    if (!resolved || !inside(resolved, realRoot)) continue;
    const handle = await open(resolved, "r").catch(() => undefined);
    if (!handle) continue;
    try {
      const info = await handle.stat();
      if (info.isFile() && info.size > 0 && info.size <= MAX_IMAGE_BYTES) {
        candidates.push({ file: resolved, mtimeMs: info.mtimeMs });
      }
    } finally {
      await handle.close();
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { file } of candidates) {
    const handle = await open(file, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size === 0 || info.size > MAX_IMAGE_BYTES) continue;
      const buf = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < info.size) {
        const { bytesRead } = await handle.read(buf, offset, info.size - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== info.size) continue;
      const mediaType = sniffImageType(buf);
      if (mediaType) return { bytes: buf, mediaType };
    } finally {
      await handle.close();
    }
  }
  return undefined;
}

function buildImagePrompt(input, refPaths) {
  const lines = [
    "Call the built-in generate_image tool once to generate the requested image.",
    `Prompt: ${input.prompt}`,
  ];
  if (input.aspectRatio && ALLOWED_ASPECT_RATIOS.has(input.aspectRatio)) {
    lines.push(`AspectRatio: ${input.aspectRatio}`);
  }
  if (input.transparentBackground) {
    lines.push("Background: clean transparent or isolated background suitable for cutout.");
  }
  if (refPaths.length) {
    lines.push("Use these reference image file paths in ImagePaths (in order):");
    for (const file of refPaths) lines.push(`- ${file}`);
  }
  lines.push("After calling generate_image, reply briefly with DONE.");
  return lines.join("\n");
}

function runAgyImageJob(agyPath, input, signal) {
  return new Promise((resolve, reject) => {
    let workDir;
    let child;
    let settled = false;
    const pending = new Map();
    let nextId = 1;
    let sessionId;
    let inlineImage;
    let agentReply = "";
    let stderrText = "";

    const cleanup = async () => {
      if (child && !child.killed) {
        try {
          child.stdin?.end();
        } catch {
          // ignore
        }
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      if (workDir) {
        await new Promise((r) => setTimeout(r, 150));
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(error);
      }
      pending.clear();
      void cleanup().finally(() => reject(error));
    };

    const finish = (image) => {
      if (settled) return;
      settled = true;
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error("Closed"));
      }
      pending.clear();
      void cleanup().finally(() => resolve(image));
    };

    const onAbort = () => fail(new Error("Image generation was cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });

    const rpc = (method, params, timeoutMs = ACP_REQUEST_TIMEOUT_MS) =>
      new Promise((res, rej) => {
        if (settled || !child?.stdin?.writable) return rej(new Error("Antigravity process closed"));
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`Antigravity timed out waiting for ${method}`));
        }, timeoutMs);
        pending.set(id, { resolve: res, reject: rej, timer });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const respond = (id, result) => {
      if (child?.stdin?.writable) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
      }
    };

    void (async () => {
      await ensureAgentDefinitions();
      workDir = await mkdtemp(path.join(os.tmpdir(), "ohmygame-agy-img-"));
      const refPaths = [];
      const refs = Array.isArray(input.references) ? input.references.slice(0, MAX_REFERENCES) : [];
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        const raw = typeof ref?.base64 === "string" ? ref.base64 : "";
        if (!raw || raw.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
          throw new Error("Invalid reference image data");
        }
        const bytes = Buffer.from(raw, "base64");
        const mediaType = sniffImageType(bytes);
        if (!mediaType || bytes.length > MAX_IMAGE_BYTES) {
          throw new Error("Unsupported or oversized reference image");
        }
        const ext = mediaType === "image/jpeg" ? "jpg" : mediaType.slice("image/".length);
        const file = path.join(workDir, `reference-${i + 1}.${ext}`);
        await writeFile(file, bytes, { mode: 0o600 });
        refPaths.push(file);
      }

      if (signal.aborted) throw new Error("Image generation was cancelled");

      child = spawn(
        agyPath,
        [
          "acp",
          "--process-per-session",
          "--add-dir",
          IMAGE_ROOT,
          "--agent",
          "ohmygame-image",
          "--include-default-customizations=false",
        ],
        {
          cwd: workDir,
          env: cleanAgyEnv(),
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        },
      );

      child.stderr.on("data", (chunk) => {
        if (stderrText.length < 4096) stderrText += chunk.toString("utf8");
      });

      child.on("error", (err) => fail(err));
      child.on("close", (code) => {
        if (!settled) {
          fail(new Error(stderrText.trim() || `Antigravity exited unexpectedly (code ${code ?? "unknown"})`));
        }
      });

      readline.createInterface({ input: child.stdout }).on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (msg.id !== undefined && !msg.method) {
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error?.message || "Antigravity ACP error"));
          } else {
            entry.resolve(msg.result);
          }
          return;
        }
        if (msg.method === "session/request_permission" && msg.id !== undefined) {
          const toolCall = record(msg.params?.toolCall);
          const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
          const allowOpt = options.find((o) => o?.kind === "allow_once" || o?.kind === "allow_always");
          const rejectOpt = options.find((o) => o?.kind === "reject_once" || o?.kind === "reject_always");
          const chosen = isGenerateImageCall(toolCall) ? allowOpt : rejectOpt;
          respond(
            msg.id,
            chosen?.optionId
              ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
              : { outcome: { outcome: "cancelled" } },
          );
          return;
        }
        if (msg.method === "session/update") {
          const update = record(msg.params?.update);
          if (!update) return;
          if (update.sessionUpdate === "tool_call_update") {
            const img = inlineImageFromToolUpdate(update);
            if (img) inlineImage = img;
          } else if (update.sessionUpdate === "agent_message_chunk") {
            const text = record(update.content)?.text;
            if (typeof text === "string" && agentReply.length < 2000) agentReply += text;
          }
        }
      });

      await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const created = await rpc("session/new", { cwd: workDir, mcpServers: [] });
      sessionId = typeof created?.sessionId === "string" ? created.sessionId : undefined;
      if (!sessionId) throw new Error("Antigravity returned no ACP session ID");

      await rpc(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: buildImagePrompt(input, refPaths) }],
        },
        GENERATION_TIMEOUT_MS,
      );

      const result = inlineImage ?? (await readBrainImage(sessionId));
      if (!result) {
        const detail = agentReply.trim();
        throw new Error(
          detail
            ? `Antigravity returned no image: ${detail.slice(0, 300)}`
            : "Antigravity returned no image. Built-in image generation may be unavailable for this account.",
        );
      }
      finish(result);
    })().catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON request body"));
      }
    });
    req.on("error", reject);
  });
}

async function probeStatus(bridgeListening) {
  const agyPath = await resolveAgyBinary();
  if (!agyPath) {
    return {
      message: "Antigravity CLI (agy) not found",
      detail: "Install agy CLI and ensure it is on PATH or in %LOCALAPPDATA%\\agy\\bin.",
      actions: ["check-status"],
    };
  }
  const env = cleanAgyEnv();
  let version = "unknown";
  try {
    const { stdout } = await execFileAsync(agyPath, ["--version"], { env, timeout: 8_000, windowsHide: true });
    version = stdout.trim() || "unknown";
  } catch {
    // Keep unknown version.
  }

  let quotaLines = [];
  let signedOut = false;
  try {
    const { stdout, stderr } = await execFileAsync(agyPath, ["usage"], { env, timeout: 12_000, windowsHide: true });
    const combined = `${stdout}\n${stderr}`;
    if (/not (?:logged|signed) in|authentication required|unauthenticated/i.test(combined)) {
      signedOut = true;
    } else {
      quotaLines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /gemini/i.test(line));
    }
  } catch {
    // Usage probe failed; still report CLI info.
  }

  if (signedOut) {
    return {
      message: `Antigravity CLI ${version} · Not signed in`,
      detail: `Run "agy acp --login" in a terminal to sign in with your Google Antigravity account.\nExecutable: ${agyPath}`,
      actions: ["check-status"],
    };
  }

  const bridgeInfo = bridgeListening
    ? `Nano Banana 2 bridge: ready on http://${BRIDGE_HOST}:${BRIDGE_PORT}`
    : `Nano Banana 2 bridge: stopped`;
  const detailLines = [
    `Executable: ${agyPath}`,
    bridgeInfo,
    ...(quotaLines.length ? ["", "Gemini Quota:", ...quotaLines] : []),
  ];
  return {
    message: `Antigravity CLI ${version} · Ready (Gemini & Nano Banana 2)`,
    detail: detailLines.join("\n"),
    actions: ["check-status"],
  };
}

export async function activate(context) {
  // Only run the shared loopback bridge and status commands in the app-wide host.
  if (!context.sessions) return;

  await ensureAgentDefinitions().catch(() => {});

  const jobs = new Map();
  let bridgeListening = false;

  const scheduleExpiry = (jobId) => {
    const job = jobs.get(jobId);
    if (!job) return;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => jobs.delete(jobId), COMPLETED_JOB_TTL_MS);
    job.timer.unref?.();
  };

  const server = http.createServer(async (req, res) => {
    const sendJson = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };

    try {
      const url = new URL(req.url || "/", `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);

      if (req.method === "GET" && url.pathname === "/health") {
        const agyPath = await resolveAgyBinary();
        return sendJson(200, { ok: Boolean(agyPath), agyPath: agyPath ?? null });
      }

      if (req.method === "POST" && url.pathname === "/jobs") {
        const body = await readJsonBody(req);
        const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
        if (!prompt) return sendJson(400, { error: "Prompt is required" });
        const agyPath = await resolveAgyBinary();
        if (!agyPath) {
          return sendJson(503, { error: "Antigravity CLI (agy) was not found on this machine" });
        }

        const jobId = randomUUID();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), GENERATION_TIMEOUT_MS + 5_000);
        timeout.unref?.();

        const entry = { status: "running", controller, timeout };
        jobs.set(jobId, entry);

        void runAgyImageJob(agyPath, { ...body, prompt }, controller.signal).then(
          (image) => {
            clearTimeout(timeout);
            const current = jobs.get(jobId);
            if (!current) return;
            current.status = "succeeded";
            current.image = image;
            scheduleExpiry(jobId);
          },
          (error) => {
            clearTimeout(timeout);
            const current = jobs.get(jobId);
            if (!current) return;
            current.status = "failed";
            current.error = error instanceof Error ? error.message : String(error);
            scheduleExpiry(jobId);
          },
        );

        return sendJson(202, { jobId });
      }

      const imageMatch = /^\/jobs\/([^/]+)\/image$/.exec(url.pathname);
      if (req.method === "GET" && imageMatch) {
        const job = jobs.get(decodeURIComponent(imageMatch[1]));
        if (!job || job.status !== "succeeded" || !job.image) {
          return sendJson(404, { error: "Generated image not found" });
        }
        res.writeHead(200, {
          "content-type": job.image.mediaType,
          "content-length": String(job.image.bytes.length),
        });
        res.end(job.image.bytes);
        return;
      }

      const jobMatch = /^\/jobs\/([^/]+)$/.exec(url.pathname);
      if (jobMatch) {
        const jobId = decodeURIComponent(jobMatch[1]);
        const job = jobs.get(jobId);
        if (!job) return sendJson(404, { error: "Image job not found" });
        if (req.method === "GET") {
          return sendJson(200, {
            status: job.status,
            ...(job.error ? { error: job.error } : {}),
          });
        }
        if (req.method === "DELETE") {
          clearTimeout(job.timeout);
          clearTimeout(job.timer);
          job.controller.abort();
          jobs.delete(jobId);
          return sendJson(200, { cancelled: true });
        }
      }

      sendJson(404, { error: "Not found" });
    } catch (error) {
      sendJson(500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise((resolve) => {
    server.once("error", (error) => {
      console.warn(`Antigravity image bridge failed to listen on ${BRIDGE_HOST}:${BRIDGE_PORT}: ${error.message}`);
      resolve();
    });
    server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
      bridgeListening = true;
      resolve();
    });
  });

  context.registerCommand("settingsStatus", () => probeStatus(bridgeListening));
  context.registerCommand("recheckStatus", () => probeStatus(bridgeListening));

  context.onDispose(async () => {
    for (const job of jobs.values()) {
      clearTimeout(job.timeout);
      clearTimeout(job.timer);
      job.controller.abort();
    }
    jobs.clear();
    if (bridgeListening) {
      bridgeListening = false;
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });
}
