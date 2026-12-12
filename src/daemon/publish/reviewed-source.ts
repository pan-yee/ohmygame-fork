import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractArchive } from "../archive-extraction.js";
import { PUBLISH_GAME_COVER_PATH } from "../../shared/publish-v1.js";

export type ReviewedBuild = {
  archive: string;
  sha256: string;
  files: Record<string, string>;
  replay?: (directory: string) => Promise<void>;
};

const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

async function extractVerified(
  zip: string,
  files: Record<string, string>,
  temporaries: string[],
) {
  const dir = await mkdtemp(path.join(tmpdir(), "ohmygame-reviewed-"));
  temporaries.push(dir);
  const dist = path.join(dir, "dist");
  await mkdir(dist);
  const missing = new Set(Object.keys(files));
  if (!missing.has("index.html")) throw new Error("Missing reviewed entry.");
  await extractArchive(zip, dist, {
    maxEntries: missing.size,
    maxBytes: 48 * 1024 * 1024,
    error: (reason) => new Error("Invalid reviewed package: " + reason),
    include: (name) => {
      if (
        !missing.delete(name) ||
        /(^|\/)(?:\.|design\/|review\/|starter\/|art-src\/|node_modules\/)|\.(?:env|key|pem|map|zip)$/i.test(
          name,
        )
      )
        throw new Error("Unexpected file in game package: " + name);
      return true;
    },
  });
  if (missing.size) throw new Error("Missing files in game package.");
  for (const [name, sha] of Object.entries(files)) {
    if (digest(await readFile(path.join(dist, name))) !== sha)
      throw new Error("Game package changed: " + name);
  }
  return dist;
}

export async function reviewedSource(
  build: ReviewedBuild,
  temporaries: string[],
) {
  // Hash and extract one private copy. Never run a build command or package a live workspace here.
  const stage = await mkdtemp(path.join(tmpdir(), "ohmygame-approved-"));
  temporaries.push(stage);
  const bytes = await readFile(build.archive);
  if (digest(bytes) !== build.sha256)
    throw new Error("Approved package changed.");
  const zip = path.join(stage, "snapshot.zip");
  await writeFile(zip, bytes, { flag: "wx" });
  return extractVerified(zip, build.files, temporaries);
}

export async function verifyPublishedZip(
  build: ReviewedBuild,
  zip: string,
  temporaries: string[],
  cover?: Buffer,
  injectedManifest?: Buffer,
) {
  const files = { ...build.files };
  if (cover) files[PUBLISH_GAME_COVER_PATH] = digest(cover);
  if (injectedManifest) files["manifest.json"] = digest(injectedManifest);
  const dist = await extractVerified(zip, files, temporaries);
  await build.replay?.(path.dirname(dist));
}
