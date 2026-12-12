import { routeProduction } from "../src/daemon/route-production.ts";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { ArtifactBuilder } from "../src/daemon/publish/archive.ts";
import { extractArchive } from "../src/daemon/archive-extraction.ts";
import { rm, readdir } from "node:fs/promises";
import { createLevel } from "../plugins/game-route-starters/production/mechanics.mjs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const root = await mkdtemp(path.join(tmpdir(), "route-qa-"));
try {
  const put = (name, value) =>
    writeFile(
      path.join(root, name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const json = async (name) =>
    JSON.parse(await readFile(path.join(root, name), "utf8"));
  const p = { workspacePath: root, id: "test", type: "web-game" };
  const host = routeProduction(process.cwd(), path.join(root, "local-data"));
  await (
    await host.prepare({
      genre: "cardPuzzle",
      engine: "HTML5 Canvas",
      rendering: "2D",
      idea: "QA",
    })
  )(p);
  await mkdir(path.join(root, "dist"));
  await put(
    "dist/face.svg",
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle r="30" cx="40" cy="40" fill="#e97555"/></svg>',
  );
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{background:#102237;color:white;margin:0;display:grid;grid-template-columns:50vw 50vw;overflow:hidden}button{height:65vh;background:#196d70;color:white;font-size:42px}
    button.show{background:#ffcb67}#again{height:30vh;width:100vw;background:#475d77}</style>
    <button>?</button><button>?</button><button id="again">Retry</button>
    <script>
      const cards=[...document.querySelectorAll('button')].slice(0,2);
      const fresh=()=>({phase:"playing",first:null,matched:0,turns:2});
      let state=fresh(),level=1;
      cards.forEach((card,i)=>card.onclick=()=>{
        if(state.phase!=="playing"||state.first===i)return;
        card.className='show';card.innerHTML='<img src="face.svg">';
        if(state.first===null) state.first=i;
        else state={phase:"won",first:null,matched:1,turns:state.turns-1};
      });
      document.getElementById('again').onclick=()=>{
        state=fresh();level++;
        cards.forEach(card=>{card.className="";card.textContent="?"});
      };
      window.__gameReview=()=>({...state,level:'level-0'+level});
    </script>`;
  const checks = [
    "artDirection",
    "graybox",
    "assets",
    "lookDevelopment",
    "spriteReadability",
    "inputAndScaling",
    "audioAndFeedback",
  ];
  const cases = [
    {
      x: 0.25,
      y: 0.3,
      detail: true,
      expect: { phase: "playing", first: 0, matched: 0, turns: 2 },
    },
    {
      x: 0.75,
      y: 0.3,
      expect: { phase: "won", first: null, matched: 1, turns: 1 },
    },
    {
      x: 0.5,
      y: 0.8,
      expect: { phase: "playing", first: null, matched: 0, turns: 2 },
    },
  ];
  const plan = {
    version: 2,
    blockers: [],
    assets: ["face.svg"],
    cases,
    visualChecks: Object.fromEntries(
      checks.map((k) => [
        k,
        {
          status: "passed",
          observation: "Regression fixture: " + k,
          evidence: "gameplay",
        },
      ]),
    ),
  };
  await put("dist/index.html", html);
  const failed = { ...plan, blockers: ["clipping"] };
  await put("design/playtest.json", failed);
  await assert.rejects(host.afterTurn(p));
  await assert.rejects(host.afterTurn(p));
  assert.match(await host.turnNotice(p), /last production check failed/);
  assert.equal((await json("review/status.json")).attempt, 1);
  assert.match((await json("review/status.json")).reason, /clipping/);
  await put("design/playtest.json", {
    ...plan,
    visualChecks: { ...plan.visualChecks, lighting: { status: "failed" } },
  });
  await assert.rejects(host.afterTurn(p));
  await put("design/playtest.json", plan);
  const interrupted = await json("review/status.json");
  await put("review/status.json", {
    ...interrupted,
    phase: "testing",
    startedAt: Date.now() - 450000,
  });
  await host.afterTurn(p);
  const r = await host.inspect(p);
  assert.equal(r.status, "ready");
  assert.equal(r.views[1].inputKind, "touch");
  const builder = new ArtifactBuilder({ approvedBuild: host.approvedBuild });
  await assert.rejects(host.requireApproval(p));
  await assert.rejects(builder.prepare(p));
  await assert.rejects(host.inspect(p, "stale"));
  assert.equal((await host.inspect(p, r.reviewSha256)).status, "approved");
  await host.requireApproval(p);
  const distOnly = await builder.prepare(p);
  await distOnly.dispose();
  await put("index.html", "Old unreviewed entry");
  const prepared = await builder.prepare(p);
  try {
    const zip = await prepared.package();
    try {
      const target = path.join(root, "unpack");
      await mkdir(target);
      await extractArchive(zip.file, target, {
        maxEntries: 10,
        maxBytes: 1024 * 1024,
        error: (r) => new Error(r),
      });
      assert.deepEqual((await readdir(target)).sort(), [
        "face.svg",
        "index.html",
      ]);
      assert.equal(
        await readFile(path.join(target, "index.html"), "utf8"),
        html,
      );
    } finally {
      await zip.dispose();
    }
  } finally {
    await prepared.dispose();
  }
  await put("design/playtest.json", JSON.stringify(plan) + " ");
  await assert.rejects(host.requireApproval(p));
  await put("design/playtest.json", plan);
  await put("dist/index.html", "changed");
  await assert.rejects(host.requireApproval(p));
  await put(
    "dist/index.html",
    html.replace(
      "state=fresh();level++;",
      "state=fresh();level=Math.min(2, level+1);",
    ),
  );
  const blueprint = await json("design/level-blueprint.json");
  blueprint.levels.push("level-02");
  await put("design/level-blueprint.json", blueprint);
  await put("data/level-02.json", { deck: [2, 2], turns: 2 });
  const extra = cases.map((c) => ({
    ...c,
    level: "level-02",
    expect: { ...c.expect, level: "level-02" },
  }));
  await put("design/playtest.json", { ...plan, cases: [...cases, ...extra] });
  await assert.rejects(host.requireApproval(p));
  await host.afterTurn(p);
  const expanded = await host.inspect(p);
  assert.equal(expanded.status, "ready");
  assert.equal(expanded.sliceId, "level-02");
  assert.equal(expanded.views[0].cases, 6);
  await assert.rejects(host.requireApproval(p));
  const baseline = await json("local-data/production/test.baseline.json");
  assert.equal(baseline.buildSha256, r.buildSha256);
  assert.equal(
    (await host.inspect(p, expanded.reviewSha256)).status,
    "approved",
  );
  await host.requireApproval(p);
  assert.equal(
    (await json("local-data/production/test.baseline.json")).buildSha256,
    r.buildSha256,
  );
  await put("data/level-01.json", { deck: [7, 7] });
  await assert.rejects(host.inspect(p, expanded.reviewSha256));
  const recipes = JSON.parse(
    await readFile(
      "plugins/game-route-starters/production/recipes.json",
      "utf8",
    ),
  );
  for (const [genre, { rules }] of Object.entries(recipes)) {
    const level = createLevel(genre, rules);
    switch (genre) {
      case "towerDefense":
        level.action("place", 0);
        level.action("place", 0);
        assert.equal(level.state.coins, 75);
        level.action("upgrade", 0);
        level.action("place", 1);
        for (let i = 0; i < rules.waves.length; i++) {
          level.action("wave");
          for (let step = 0; step < 200; step++) level.step(0.1);
        }
        break;
      case "cardPuzzle":
        for (const i of [0, 0, 5, 1, 7, 2, 4, 3, 6]) level.action("reveal", i);
        break;
      case "miniatureWorld":
        for (const point of [...rules.landmarks, rules.gate])
          level.action("interact", ...point);
        break;
      case "actionRoguelike":
        level.action("dodge");
        level.action("hit");
        assert.equal(level.state.hp, 100);
        level.action("upgrade");
        level.step(rules.duration);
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
  const histories = (
    await readdir(path.join(root, "local-data/production"))
  ).filter((f) => f.endsWith(".history.json"));
  const samples = (await json("local-data/production/" + histories[0])).samples;
  assert.equal(samples.length, 2);
  assert.equal(samples[0].sha256, r.buildSha256);
  assert.deepEqual(samples[0].resolved[0].changed, ["playtest"]);
  assert.ok(!JSON.stringify(samples).includes("clipping"));
  assert.deepEqual(samples[0].priorFailures, ["complete-visual-review"]);
  const next = path.join(root, "next");
  await mkdir(next);
  await (
    await host.prepare({
      genre: "cardPuzzle",
      engine: "HTML5 Canvas",
      rendering: "2D",
      idea: "Next QA",
    })
  )({ id: "second", workspacePath: next });
  assert.equal(
    JSON.parse(
      await readFile(path.join(next, "design/level-blueprint.json"), "utf8"),
    ).previousBenchmark.sha256,
    expanded.buildSha256,
  );
  const alternate = path.join(root, "alternate");
  await mkdir(alternate);
  await (
    await host.prepare({
      genre: "cardPuzzle",
      engine: "Phaser",
      rendering: "2D",
      idea: "Other engine",
    })
  )({ id: "other", workspacePath: alternate });
  assert.equal(
    (await json("alternate/design/level-blueprint.json")).previousBenchmark,
    null,
  );
  console.log(
    "Five simulations, desktop and touch, approval, repair, final ZIP replay, expansion and benchmark passed.",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
