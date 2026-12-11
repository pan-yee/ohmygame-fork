import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

const stages = ["artDirection", "graybox", "assets", "lookDevelopment", "gameplay", "performance", "packagedBuild"];
const evidenceKinds = ["overview", "closeup", "gameplay", "assetReport", "performanceReport", "playtestReport"];
const pipelineChecks = new Map([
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

async function check(args) {
  const [workspace, mode, buildId] = args;
  if (!workspace || args.length !== (mode ? 3 : 1) || (mode && (mode !== "--expand" || !buildId)))
    throw new Error("Usage: node scripts/check-first-level.mjs <workspace> [--expand <build-id>]");
  const root = await realpath(workspace);
  async function file(relative) {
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
  const review = JSON.parse(source);
  if (review?.schemaVersion !== 1 || ![review.sliceId, review.buildId, review.target?.engine,
    review.target?.renderer, review.target?.device].every(value => typeof value === "string" && value.trim()))
    throw new Error("Review needs schemaVersion 1, slice and build IDs, and a target engine, renderer and device.");
  // Original reviews without a pipeline field were all for 3D.
  const pipeline = review.pipeline === undefined ? "3d" : review.pipeline;
  const requirements = pipelineChecks.get(pipeline);
  if (!requirements) throw new Error("Review pipeline must be 2d, 2.5d or 3d.");
  const pending = [...stages, ...requirements.checks].filter(stage => review.checks?.[stage] !== "passed");
  if (pending.length) throw new Error(`Review checks not passed: ${pending.join(", ")}`);
  if (!Array.isArray(review.blockers) || review.blockers.length > 0)
    throw new Error("Resolve all recorded blockers before requesting approval.");
  const digest = createHash("sha256").update(source).update("\0");
  const seen = new Set();
  for (const kind of [...evidenceKinds, ...requirements.evidence]) {
    const target = await file(review.evidence?.[kind]);
    if (seen.has(target)) throw new Error(`Review evidence must be distinct: ${kind}`);
    seen.add(target);
    const content = createHash("sha256");
    for await (const chunk of createReadStream(target)) content.update(chunk);
    digest.update(kind).update("\0").update(content.digest("hex")).update("\0");
  }
  const reviewSha256 = digest.digest("hex");
  if (mode === "--expand") {
    if (review.buildId !== buildId) throw new Error("The requested build differs from the reviewed build.");
    const receiptPath = await file("design/first-level-approval.json").catch(cause => {
      if (cause.code === "ENOENT") throw new Error("Expansion blocked: human approval receipt is missing.");
      throw cause;
    });
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    if (receipt?.decision !== "approved" || receipt.sliceId !== review.sliceId || receipt.buildId !== review.buildId ||
      receipt.reviewSha256 !== reviewSha256 || typeof receipt.reviewer !== "string" || !receipt.reviewer.trim() ||
      typeof receipt.approvedAt !== "string" || Number.isNaN(Date.parse(receipt.approvedAt)))
      throw new Error("Expansion blocked: human approval does not match this build and its current evidence.");
    if (receipt.score !== 10)
      throw new Error("Expansion blocked: the human review must explicitly score this build 10/10.");
  }
  console.log(JSON.stringify({
    status: mode === "--expand" ? "approved-for-expansion" : "ready-for-human-review",
    sliceId: review.sliceId, buildId: review.buildId, pipeline, reviewSha256,
  }, null, 2));
}

try { await check(process.argv.slice(2)); }
catch (cause) {
  console.error(cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
}
