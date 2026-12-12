import { createHash } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import path from "node:path";

const hash = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
const visual = {
  "2d": ["spriteReadability", "inputAndScaling"],
  "2.5d": [
    "projectionAndPicking",
    "depthAndOcclusion",
    "elevationAndCollision",
  ],
  "3d": ["cameraCollision", "lighting", "materials"],
};

export async function productionPlan(root: string) {
  const inputs: Record<string, string> = {};
  async function load(name: string) {
    const file = path.join(root, name);
    if (!(await lstat(file)).isFile())
      throw new Error("Expected a regular project file: " + name);
    const bytes = await readFile(file);
    inputs[name] = hash(bytes);
    return JSON.parse(bytes.toString("utf8"));
  }
  for (const folder of ["data", "design"]) {
    if (!(await lstat(path.join(root, folder))).isDirectory())
      throw new Error("Expected a local " + folder + " directory.");
  }
  const bp = await load("design/level-blueprint.json");
  const plan = await load("design/playtest.json");
  if (plan.version !== undefined && plan.version !== 2)
    throw new Error("Unsupported playtest version. Keep the original file.");
  const levels: string[] = bp.levels;
  if (
    bp.schemaVersion !== 1 ||
    !Object.hasOwn(visual, bp.pipeline) ||
    !Array.isArray(levels) ||
    !levels.length ||
    levels.length > 99 ||
    levels.some((id, i) => id !== "level-" + String(i + 1).padStart(2, "0"))
  )
    throw new Error(
      "List consecutive levels starting with level-01 in a supported blueprint.",
    );
  if (!Array.isArray(plan.blockers) || plan.blockers.length)
    throw new Error(
      "Record and resolve blockers before review. " +
        JSON.stringify(plan.blockers)?.slice(0, 350),
    );
  const checks = [
    "artDirection",
    "graybox",
    "assets",
    "lookDevelopment",
    "audioAndFeedback",
    ...visual[bp.pipeline as keyof typeof visual],
  ];
  for (const key of checks) {
    const result = plan.visualChecks?.[key];
    if (
      result?.status !== "passed" ||
      typeof result.observation !== "string" ||
      result.observation.trim().length < 8 ||
      ![
        "overview",
        "closeup",
        "gameplay",
        "viewportComparison",
        "assetReport",
        "spatialReport",
      ].includes(result.evidence) ||
      /\b(?:fail(?:ed|ure)?|unresolved|blocked|pending|not (?:tested|run|checked)|todo)\b|未通过|未测试|未解决|待修复|失败/i.test(
        result.observation,
      )
    )
      throw new Error(
        "Missing or failed visualChecks." +
          key +
          ". Record a passed observation with an evidence reference.",
      );
  }
  if (
    Object.values(plan.visualChecks).some(
      (item) => (item as { status?: string })?.status !== "passed",
    )
  )
    throw new Error("Resolve all failed or untested visualChecks.");
  if (
    !Array.isArray(plan.cases) ||
    plan.cases.length < 3 ||
    plan.cases.length > 30 ||
    !plan.cases.some((c: { detail?: boolean }) => c.detail === true)
  )
    throw new Error("Supply 3–30 input cases, including a detail view.");
  let previous = -1;
  for (const c of plan.cases) {
    const index = levels.indexOf(c.level ?? "level-01");
    if (
      index < previous ||
      index > previous + 1 ||
      (index > 0 && c.expect?.level !== levels[index])
    )
      throw new Error(
        "Exercise each level in order and assert the active level on expansion inputs.",
      );
    previous = index;
  }
  if (previous !== levels.length - 1)
    throw new Error("Every listed level needs input cases.");
  for (const id of levels) {
    const rules = await load("data/" + id + ".json");
    if (
      !rules ||
      typeof rules !== "object" ||
      Array.isArray(rules) ||
      !Object.keys(rules).length
    )
      throw new Error("Missing playable rules for " + id);
  }
  const base = hash(
    JSON.stringify({
      blueprint: { ...bp, levels: ["level-01"] },
      rules: inputs["data/level-01.json"],
      cases: plan.cases.filter(
        (c: { level?: string }) => !c.level || c.level === "level-01",
      ),
    }),
  );
  return { bp, plan, levels, inputs, base, checks };
}
