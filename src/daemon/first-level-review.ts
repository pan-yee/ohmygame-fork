import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

const stages = ["artDirection", "graybox", "assets", "lookDevelopment", "gameplay", "performance", "packagedBuild"];
const evidenceKinds = ["overview", "closeup", "gameplay", "assetReport", "performanceReport", "playtestReport"];

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
const pipelineChecks = new Map<string, { checks: string[]; evidence: string[] }>([
  ["2d", {
    checks: ["spriteReadability", "inputAndScaling", "audioAndFeedback"],
    evidence: ["viewportComparison"],
  }],
  ["2.5d", {
    checks: ["projectionAndPicking", "depthAndOcclusion", "elevationAndCollision", "audioAndFeedback"],
    evidence: ["viewportComparison", "spatialReport"],
  }],
  ["3d", { checks: [], evidence: [] }],
]);

export async function checkFirstLevel(workspace: string, expansionBuildId?: string) {
  const root = await realpath(workspace);
  async function file(relative: unknown) {
    if (typeof relative !== "string" || !relative || path.isAbsolute(relative) ||
      relative.split(/[\\/]/).includes("..") || relative.includes(":"))
      throw new Error("Review files must be workspace-relative.");
    const target = await realpath(path.resolve(root, relative));
    const resolved = path.relative(root, target);
    if (path.isAbsolute(resolved) || resolved === ".." || resolved.startsWith(".." + path.sep))
      throw new Error(`Review file leaves the workspace: ${relative}`);
    const info = await stat(target);
    if (!info.isFile() || info.size === 0) throw new Error(`Review file is empty or is not a file: ${relative}`);
    return target;
  }
  const manifestPath = await file("design/first-level-review.json");
  const source = await readFile(manifestPath);
  const review = JSON.parse(source.toString("utf8"));
  if (review?.schemaVersion !== 1 || ![review.sliceId, review.buildId, review.target?.engine,
    review.target?.renderer, review.target?.device].every(value => typeof value === "string" && value.trim()))
    throw new Error("Review needs schemaVersion 1, slice and build IDs, and a target engine, renderer and device.");
  // Original reviews without a pipeline field were all for 3D.
  const pipeline = review.pipeline === undefined ? "3d" : review.pipeline;
  const requirements = pipelineChecks.get(pipeline);
  if (!requirements) throw new Error("Review pipeline must be 2d, 2.5d or 3d.");
  const pending = [...stages, ...requirements.checks].filter(stage => review.checks?.[stage] !== "passed");
  if (review.managedVersion === 2 && pipeline === "3d") {
    for (const key of ["cameraCollision", "lighting", "materials", "audioAndFeedback"])
      if (review.checks?.[key] !== "passed") pending.push(key);
    if (!review.evidence?.viewportComparison || !review.evidence?.spatialReport)
      throw new Error("Managed 3D review requires viewport and spatial evidence.");
  }
  if (pending.length) throw new Error(`Review checks not passed: ${pending.join(", ")}`);
  if (!Array.isArray(review.blockers) || review.blockers.length > 0)
    throw new Error("Resolve all recorded blockers before requesting approval.");
  if (typeof review.buildArtifact !== "string" || !review.buildArtifact.trim())
    throw new Error("Review needs buildArtifact pointing to the packaged build or self-contained game file actually reviewed.");
  const artifact = await file(review.buildArtifact);
  if (artifact === manifestPath) throw new Error("The review manifest cannot be the build artifact.");
  const buildSha256 = await hashFile(artifact);
  const digest = createHash("sha256").update(source).update("\0").update(buildSha256).update("\0");
  const seen = new Set([manifestPath, artifact]);
  const optionalEvidence = ["viewportComparison", "spatialReport"].filter(kind => review.evidence?.[kind]);
  for (const kind of new Set([...evidenceKinds, ...requirements.evidence, ...optionalEvidence])) {
    const target = await file(review.evidence?.[kind]);
    if (seen.has(target)) throw new Error(`Review evidence must be distinct: ${kind}`);
    seen.add(target);
    digest.update(kind).update("\0").update(await hashFile(target)).update("\0");
  }
  const reviewSha256 = digest.digest("hex");
  if (expansionBuildId !== undefined) {
    if (review.buildId !== expansionBuildId) throw new Error("The requested build differs from the reviewed build.");
    const receiptPath = await file("design/first-level-approval.json").catch(cause => {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") throw new Error("Expansion blocked: human approval receipt is missing.");
      throw cause;
    });
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    if (receipt?.decision !== "approved" || receipt.sliceId !== review.sliceId || receipt.buildId !== review.buildId ||
      receipt.reviewSha256 !== reviewSha256 || typeof receipt.reviewer !== "string" || !receipt.reviewer.trim() ||
      typeof receipt.approvedAt !== "string" || Number.isNaN(Date.parse(receipt.approvedAt)))
      throw new Error("Expansion blocked: human approval does not match this build artifact and its current evidence.");
    if (receipt.score !== 10)
      throw new Error("Expansion blocked: the human review must explicitly score this build 10/10.");
  }
  return {
    status: expansionBuildId !== undefined ? "approved-for-expansion" : "ready-for-human-review",
    sliceId: review.sliceId, buildId: review.buildId, pipeline, buildSha256, reviewSha256,
  };
}
