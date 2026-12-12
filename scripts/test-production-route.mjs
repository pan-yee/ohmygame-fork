import { routeProduction } from "../src/daemon/route-production.ts";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { rm } from "node:fs/promises";
import { createLevel } from "../plugins/game-route-starters/production/mechanics.mjs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const root = await mkdtemp(path.join(tmpdir(), "route-qa-"));
try {
  const p = { workspacePath: root, id: "test", type: "web-game" };
  const host = routeProduction(process.cwd(), path.join(root, "local-data"));
  await (
    await host.prepare({ genre: "cardPuzzle", engine: "Phaser", rendering: "2D", idea: "QA" })
  )(p);
  await mkdir(path.join(root, "dist"));
  await writeFile(
    path.join(root, "dist/index.html"),
    '<body style="background:#182c48;color:white;font-size:80px">QA<button style="width:100%;height:60vh;font-size:80px" onclick="this.textContent=++n">0</button><script>let n=0;window.__gameReview=()=>({n})</script></body>',
  );
  await writeFile(
    path.join(root, "design/playtest.json"),
    JSON.stringify({
      assets: ["index.html"],
      cases: [1, 2, 3].map((n) => ({ x: 0.4, y: 0.4, detail: n === 2, expect: { n } })),
      visualChecks: Object.fromEntries(
        [
          "artDirection",
          "graybox",
          "assets",
          "lookDevelopment",
          "spriteReadability",
          "inputAndScaling",
          "audioAndFeedback",
        ].map((k) => [k, "automated QA fixture"]),
      ),
    }),
  );
  console.log(root);
  const plan = await readFile(path.join(root, "design/playtest.json"), "utf8");
  await writeFile(path.join(root, "design/playtest.json"), JSON.stringify({ cases: [{}] }));
  await assert.rejects(host.afterTurn(p));
  assert.equal(JSON.parse(await readFile(path.join(root, "review/status.json"), "utf8")).phase, "repair");
  await writeFile(path.join(root, "design/playtest.json"), plan);
  await host.afterTurn(p);
  const r = await host.inspect(p);
  assert.equal(r.status, "ready");
  await assert.rejects(host.requireApproval(p));
  await assert.rejects(host.inspect(p, "stale"));
  assert.equal((await host.inspect(p, r.reviewSha256)).status, "approved");
  await host.requireApproval(p);
  await writeFile(path.join(root, "design/playtest.json"), plan + " ");
  await assert.rejects(host.requireApproval(p));
  await writeFile(path.join(root, "design/playtest.json"), plan);
  await writeFile(path.join(root, "dist/index.html"), "changed");
  await assert.rejects(host.requireApproval(p));
  const recipes = JSON.parse(await readFile("plugins/game-route-starters/production/recipes.json", "utf8"));
  for (const [genre, { rules }] of Object.entries(recipes)) {
    const level = createLevel(genre, rules);
    switch (genre) {
      case "towerDefense":
        level.action("place", 0);
        level.action("place", 0);
        assert.equal(level.state.coins, 75);
        for (const count of rules.waves) {
          level.action("wave");
          for (let i = 0; i < count; i++) level.action("kill");
        }
        break;
      case "cardPuzzle":
        for (const i of [0, 0, 5, 1, 7, 2, 4, 3, 6]) level.action("reveal", i);
        break;
      case "miniatureWorld":
        for (const point of [...rules.landmarks, rules.gate]) level.action("interact", ...point);
        break;
      case "actionRoguelike":
        level.action("dodge");
        level.action("hit");
        assert.equal(level.state.hp, 100);
        level.action("upgrade");
        level.step(60);
        for (let i = 0; i < 6; i++) {
          level.action("attack");
          level.step(0.25);
        }
        break;
      case "isometricStrategy":
        level.action("build", 4, 3);
        assert.equal(level.state.supply, 16);
        for (const point of [
          [1, 0],
          [2, 0],
          [2, 1],
          [3, 1],
          [4, 1],
          [4, 2],
          [4, 3],
          [5, 3],
          [6, 3],
          [6, 4],
          [6, 5],
          [6, 6],
        ])
          level.action("build", ...point);
        break;
    }
    assert.equal(level.state.phase, "won", genre);
  }
  const next = path.join(root, "next");
  await mkdir(next);
  await (
    await host.prepare({ genre: "cardPuzzle", engine: "Phaser", rendering: "2D", idea: "Next QA" })
  )({ id: "second", workspacePath: next });
  assert.equal(
    JSON.parse(await readFile(path.join(next, "design/level-blueprint.json"), "utf8")).previousBenchmark.sha256,
    r.buildSha256,
  );
  assert.deepEqual(
    JSON.parse(await readFile(path.join(next, "design/level-blueprint.json"), "utf8")).previousBenchmark
      .priorFailures,
    ["complete-visual-review"],
  );
  console.log("Five simulations, dual viewport playtest, approval, repair, stale build and benchmark passed.");
} finally {
  await rm(root, { recursive: true, force: true });
}
