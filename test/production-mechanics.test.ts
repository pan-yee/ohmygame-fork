import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = "../plugins/game-route-starters/production/";
const { createLevel } = await import(source + "mechanics.mjs");
const { assertGameplay } = await import(source + "gameplay-contract.mjs");
const recipes = JSON.parse(readFileSync(new URL(source + "recipes.json", import.meta.url), "utf8"));

// Record actual snapshots from the same code a managed project receives.
// Each positive run must also fail when progress, completion or restart is missing.
function session(genre: string, overrides: Record<string, unknown> = {}) {
  const rules = { ...recipes[genre].rules, ...overrides };
  const level = createLevel(genre, rules);
  const { action, step, state } = level;
  const cases: Array<{ expect: Record<string, unknown> }> = [];
  const capture = () => cases.push({ expect: structuredClone(state) });
  function verify() {
    expect(state.phase).toBe("won");
    capture();
    expect(() => assertGameplay(genre, cases)).toThrow(/restart/);
    action("restart");
    expect(state).toEqual(createLevel(genre, rules).state);
    capture();
    expect(() => assertGameplay(genre, cases)).not.toThrow();
    const counters = cases.map(({ expect: s }, n) => ({ expect: { phase: s.phase, n } }));
    expect(() => assertGameplay(genre, counters)).toThrow(/Gameplay/);
    expect(() => assertGameplay(genre, cases.filter(c => c.expect.phase !== "won"))).toThrow(/win/);
  }
  return { rules, action, state, step, capture, verify, level };
}

describe("managed route gameplay", () => {
  it("uses SDK slots, upgrades, paths and real enemy resolution until the final wave", () => {
    const { action, state, step, rules, capture, verify } = session("towerDefense");
    for (const index of [999, -1, 0.5, "0", rules.slots.length]) action("place", index);
    action("upgrade", 0);
    expect(state.coins).toBe(rules.coins);
    action("place", 0);
    action("place", 0);
    expect(state.coins).toBe(75);
    capture();
    action("upgrade", 0);
    expect(state.coins).toBe(40);
    capture();
    action("upgrade", 0);
    expect(state.towerLevel).toBe(2);
    action("place", 1);
    const damage = new Set<number>();
    for (const count of rules.waves) {
      action("wave");
      action("kill");
      action("wave");
      expect(state.remaining).toBe(count);
      step(0.1);
      expect(state.enemies[0].x).toBeGreaterThan(0);
      for (let i = 0; i < 200; i++) {
        step(0.1);
        for (const shot of state.shots) damage.add(shot.damage);
      }
      expect(state.remaining).toBe(0);
    }
    expect(damage.has(rules.tower.upgrades[0].damage)).toBe(true);
    expect(state.kills).toBe(23);
    verify();
  });

  it("depletes the base on actual leaks and discards the old wave on retry", () => {
    const { action, state, step } = session("towerDefense", { baseHP: 1 });
    action("wave");
    for (let i = 0; i < 100; i++) step(0.1);
    expect(state).toMatchObject({ phase: "lost", baseHP: 0, kills: 0 });
    action("restart");
    expect(state).toMatchObject({ phase: "playing", baseHP: 1, wave: 0, enemies: [] });
  });

  it("guards the exit, sweeps obstacle collisions and resolves the orbit camera", () => {
    const { state, action, rules, capture, verify } = session("miniatureWorld");
    expect(state.cameraDistance).toBeLessThan(rules.cameraDistance);
    action("interact");
    action("move", 0, 6);
    expect(state.playerZ).toBe(0);
    capture();
    action("orbit", Math.PI);
    expect(state.cameraDistance).toBe(rules.cameraDistance);
    for (const landmark of rules.landmarks) {
      action("move", ...landmark);
      action("interact");
      action("interact");
      capture();
    }
    expect(state).toMatchObject({ collected: 3, phase: "playing", gateOpen: true });
    action("interact", ...rules.gate);
    verify();
  });

  it("locks cards during mismatch feedback, supports loss, retry and last-turn victory", () => {
    const { state, action, rules, step, capture, verify } = session("cardPuzzle", { turns: 4 });
    action("reveal", 0);
    action("reveal", 1);
    action("reveal", 5);
    expect(state).toMatchObject({ first: 0, second: 1, turns: 3 });
    for (let i = 0; i < 3; i++) {
      step(rules.mismatchSeconds);
      action("reveal", 0);
      action("reveal", 1);
    }
    expect(state.phase).toBe("lost");
    action("restart");
    action("reveal", 0);
    action("reveal", 0);
    capture();
    for (const i of [5, 0, 1, 7, 2, 4, 3, 6]) action("reveal", i);
    expect(state.turns).toBe(0);
    verify();
  });

  it("applies one hit per swing, stagger, counterattack, timed evasion and capped stacking", () => {
    const { state, action, step, rules, capture, verify } = session("actionRoguelike");
    capture();
    const x = state.enemyX;
    action("attack");
    action("attack");
    expect(state.hits).toBe(1);
    expect(state.enemyX).not.toBe(x);
    capture();
    step(2);
    expect(state.hp).toBeLessThan(rules.hp);
    expect(state.enemyX).not.toBe(x);
    action("dodge");
    const hp = state.hp;
    action("hit");
    expect(state.hp).toBe(hp);
    step(rules.dodgeSeconds);
    action("hit");
    expect(state.hp).toBeLessThan(hp);
    action("upgrade");
    action("upgrade");
    action("upgrade");
    expect(state.damage).toBe(25);
    capture();
    step(rules.duration - state.time);
    for (let i = 0; i < 5; i++) {
      action("attack");
      step(rules.attackCooldown);
    }
    verify();
  });

  it("requires a new counterattack after a hit, including when the stagger animation has ended", () => {
    const cases = [
      { expect: { phase: "playing", enemyHP: 40, staggers: 0, damage: 15 } },
      { expect: { phase: "playing", enemyHP: 25, staggers: 1, counterattacks: 1 } },
      { expect: { phase: "playing", damage: 20, counterattacks: 1 } },
      { expect: { phase: "won", enemyHP: 0, hp: 90 } },
      { expect: { phase: "playing", hp: 100, hits: 0 } },
    ];
    expect(() => assertGameplay("actionRoguelike", cases)).toThrow(/counterattacks/);
    cases[2].expect.counterattacks = 2;
    expect(() => assertGameplay("actionRoguelike", cases)).not.toThrow();
  });

  it("does not damage an out-of-reach enemy and clears all combat timers after loss", () => {
    const { state, action, step } = session("actionRoguelike", { hp: 10 });
    action("move", 0, 0);
    action("attack");
    expect(state.hits).toBe(0);
    step(10);
    expect(state.phase).toBe("lost");
    action("restart");
    expect(state).toMatchObject({ phase: "playing", hp: 10, cooldown: 0, attackCd: 0, hits: 0 });
  });

  it("picks elevated tiles at two zooms and rejects invalid builds without charging twice", () => {
    const { level, rules, state, action, capture, verify } = session("isometricStrategy");
    for (const zoom of [1, 1.75]) {
      action("zoom", zoom);
      action("pick", ...level.project(1, 1));
      expect(state.selected).toEqual([1, 1]);
      capture();
    }
    const front = { x: 2, z: 3, id: "front" }, back = { x: 1, z: 1, id: "back" };
    expect(level.depthOrder([front, back])).toEqual([back, front]);
    action("build", 4, 3);
    expect(state.supply).toBe(rules.supply);
    action("pick", ...level.project(1, 0));
    action("build");
    action("build");
    expect(state.supply).toBe(rules.supply - 1);
    for (const tile of [[2, 0], [2, 1], [3, 1], [4, 1], [4, 2], [4, 3], [5, 3], [6, 3], [6, 4], [6, 5], [6, 6]])
      action("build", ...tile);
    verify();
  });
});
