import { open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { resolveWorkspaceEntry } from "./workspace.js";

const MODEL_BUDGET = 15 * 1024 * 1024;

async function modelJson(file: string, size: number): Promise<unknown> {
  if (path.extname(file).toLowerCase() === ".gltf") return JSON.parse(await readFile(file, "utf8"));
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    // Older canvas entries can be opaque model references.
    if (header.toString("ascii", 0, 4) !== "glTF") return undefined;
    const length = header.readUInt32LE(12);
    if (bytesRead !== 20 || header.readUInt32LE(4) !== 2 || header.readUInt32LE(8) !== size ||
      header.toString("ascii", 16, 20) !== "JSON" || length > size - 20)
      throw new Error("Invalid GLB JSON chunk.");
    const json = Buffer.alloc(length);
    if ((await handle.read(json, 0, length, 20)).bytesRead !== length) throw new Error("Incomplete GLB JSON chunk.");
    return JSON.parse(json.toString("utf8"));
  } finally { await handle.close(); }
}

export async function auditCanvasModel(workspace: string, file: string): Promise<string[]> {
  const extension = path.posix.extname(file).toLowerCase();
  if (extension !== ".gltf" && extension !== ".glb") return [];
  const { absolutePath } = await resolveWorkspaceEntry(workspace, file);
  const { size } = await stat(absolutePath);
  if (size > MODEL_BUDGET)
    return [`Model is ${(size / 1024 ** 2).toFixed(2)} MiB and exceeds the 15 MiB web asset budget.`];
  const json = await modelJson(absolutePath, size) as { images?: { uri?: unknown }[]; buffers?: { uri?: unknown }[] } | undefined;
  const issues: string[] = [];
  let totalBytes = size;
  const counted = new Set([absolutePath]);
  for (const uri of new Set([...(json?.images ?? []), ...(json?.buffers ?? [])].map(entry => entry.uri))) {
    if (typeof uri !== "string" || /^data:/i.test(uri)) continue;
    try {
      const decoded = decodeURIComponent(uri.split(/[?#]/, 1)[0]);
      if (!decoded || /[:\\]/.test(decoded) || decoded.startsWith("/") || decoded.includes("\0"))
        throw new Error("Use a local relative path.");
      const target = await resolveWorkspaceEntry(workspace, path.posix.join(path.posix.dirname(file), decoded));
      if (counted.has(target.absolutePath)) continue;
      const dependency = await stat(target.absolutePath);
      if (!dependency.isFile()) throw new Error("Reference must point to a file.");
      counted.add(target.absolutePath);
      totalBytes += dependency.size;
    } catch (cause) {
      issues.push(`Model reference "${uri}" cannot be loaded: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  if (totalBytes > MODEL_BUDGET)
    issues.push(`Model and local dependencies total ${(totalBytes / 1024 ** 2).toFixed(2)} MiB and exceed the 15 MiB web asset budget.`);
  return issues;
}
