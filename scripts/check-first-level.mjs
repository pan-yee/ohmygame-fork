import { checkFirstLevel } from "../src/daemon/first-level-review.ts";

try {
  const [workspace, mode, buildId, ...extra] = process.argv.slice(2);
  if (!workspace || extra.length || (mode !== undefined && (mode !== "--expand" || !buildId)))
    throw new Error("Usage: node scripts/check-first-level.mjs <workspace> [--expand <build-id>]");
  console.log(JSON.stringify(await checkFirstLevel(workspace, buildId), null, 2));
} catch (cause) {
  console.error(cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
}
