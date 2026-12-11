import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it.each([
  { pipeline: "2d", extraChecks: ["spriteReadability", "inputAndScaling", "audioAndFeedback"], extraEvidence: ["viewportComparison"] },
  { pipeline: "2.5d", extraChecks: ["projectionAndPicking", "depthAndOcclusion", "elevationAndCollision", "audioAndFeedback"],
    extraEvidence: ["viewportComparison", "spatialReport"] },
  { pipeline: "3d", extraChecks: [], extraEvidence: [] },
])("requires matching evidence and human 10/10 approval for $pipeline", async ({ pipeline, extraChecks, extraEvidence }) => {
  const workspace = await mkdtemp(path.join(tmpdir(), "ohmygame-level-review-"));
  try {
    await mkdir(path.join(workspace, "design"));
    const checks = Object.fromEntries(
      ["artDirection", "graybox", "assets", "lookDevelopment", "gameplay", "performance", "packagedBuild", ...extraChecks]
        .map(stage => [stage, "passed"]),
    );
    const evidence = Object.fromEntries(
      ["overview", "closeup", "gameplay", "assetReport", "performanceReport", "playtestReport", ...extraEvidence]
        .map(kind => [kind, `${kind}.fixture`]),
    );
    for (const [kind, file] of Object.entries(evidence))
      await writeFile(path.join(workspace, file), kind);
    const review = { schemaVersion: 1, pipeline, sliceId: "level-01", buildId: "build-01",
      target: { engine: "engine", renderer: "renderer", device: "device" }, checks, blockers: [], evidence };
    const manifest = path.join(workspace, "design/first-level-review.json");
    const writeReview = () => writeFile(manifest, JSON.stringify(review));
    const check = (...args: string[]) => run(process.execPath, [path.resolve("scripts/check-first-level.mjs"), workspace, ...args]);
    await writeReview();
    const { stdout } = await check();
    const result = JSON.parse(stdout);
    expect(result.status).toBe("ready-for-human-review");
    expect(result.pipeline).toBe(pipeline);
    await expect(check("--expand", "build-01")).rejects.toMatchObject({ stderr: expect.stringContaining("approval receipt is missing") });

    const writeApproval = (score: number) => writeFile(path.join(workspace, "design/first-level-approval.json"), JSON.stringify({
      score,
      decision: "approved", sliceId: review.sliceId, buildId: review.buildId, reviewSha256: result.reviewSha256,
      reviewer: "Test reviewer", approvedAt: "2026-12-10T10:00:00Z",
    }));
    await writeApproval(9);
    await expect(check("--expand", "build-01")).rejects.toMatchObject({ stderr: expect.stringContaining("10/10") });
    await writeApproval(10);
    expect(JSON.parse((await check("--expand", "build-01")).stdout).status).toBe("approved-for-expansion");
    await expect(check("--expand", "build-02")).rejects.toMatchObject({ stderr: expect.stringContaining("differs from the reviewed build") });
    const changed = extraEvidence.at(-1) ?? "closeup";
    await writeFile(path.join(workspace, evidence[changed]), "changed evidence");
    await expect(check("--expand", "build-01")).rejects.toMatchObject({ stderr: expect.stringContaining("does not match") });
    const pending = extraChecks.at(-1) ?? "performance";
    checks[pending] = "pending";
    await writeReview();
    await expect(check()).rejects.toMatchObject({ stderr: expect.stringContaining(`Review checks not passed: ${pending}`) });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
