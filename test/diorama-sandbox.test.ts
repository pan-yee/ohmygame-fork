import { describe, expect, it } from "vitest";
import { DioramaCameraRig, DioramaSandboxCoordinator } from "../packages/game-sdk/src/diorama-sandbox.js";
import type { TowerDefenseConfig } from "../packages/game-sdk/src/tower-defense.js";

const origin = { x: 0, y: 0, z: 0 };
const explore = { targets: [{ ...origin, id: "supply", label: "Supply", radius: 1 }] };
const wave = [{ enemyType: "scout", count: 1, intervalSec: 1, hp: 1, speed: 1, rewardGold: 2 }];
const defense: TowerDefenseConfig = {
  initialGold: 0, baseHp: 1,
  waypoints: [origin, { x: 1, z: 0 }],
  slots: [{ ...origin, id: "slot" }],
  towers: [{ id: "tower", name: "Tower", cost: 4, range: 2, cooldownSec: 0.2, damage: 1 }],
  waves: [wave, wave],
  cardOffers: { 1: [{ id: "damage", damageMultiplier: 2 }, { id: "rate", fireRateMultiplier: 2 }, { id: "keep" }] },
};

describe("3D diorama sandbox", () => {
  it("transfers completion gold once, gates waves during drafts, and reaches victory", () => {
    const game = new DioramaSandboxCoordinator({ mode: "hybrid", explore, defense, completionGold: 5 });
    expect(game.buildTower("slot", "tower")).toBe(false);
    expect(game.step(0, origin)).toMatchObject({ phase: "defense", cameraMode: "tactical", gold: 5, defensePhase: "ready" });
    expect(game.buildTower("slot", "tower")).toBe(true);
    expect(game.startNextWave()).toBe(true);
    expect(game.switchPhase("explore")).toBe(false);
    expect(game.step(0.05, origin)).toMatchObject({ phase: "explore", cameraMode: "follow", defensePhase: "draft", gold: 3 });
    expect(game.step(0, origin)).toMatchObject({ phase: "explore", gold: 3 });
    expect(game.switchPhase("defense")).toBe(true);
    expect(game.startNextWave()).toBe(false);
    expect(game.chooseCard("damage")).toBe(true);
    expect(game.chooseCard("rate")).toBe(false);
    expect(game.startNextWave()).toBe(true);
    for (let tick = 0; tick < 4; tick++) game.step(0.25, origin);
    expect(game.step(0, origin)).toMatchObject({ phase: "victory", gold: 5 });
    expect(game.switchPhase("explore")).toBe(false);
  });

  it("runs standalone exploration and defense with their own terminal outcomes", () => {
    const adventure = new DioramaSandboxCoordinator({ mode: "explore", explore });
    expect(adventure.step(0, origin)).toMatchObject({ phase: "victory", cameraMode: "follow" });
    const siege = new DioramaSandboxCoordinator({ mode: "defense", defense });
    expect(siege.startNextWave()).toBe(true);
    for (let tick = 0; tick < 5; tick++) siege.step(0.25);
    expect(siege.step(0)).toMatchObject({ phase: "defeat", cameraMode: "tactical", baseHp: 0 });
  });

  it("tests collision against the interpolated camera arm during a reversible transition", () => {
    const rig = new DioramaCameraRig();
    const follow = { position: { x: 0, y: 0, z: 4 }, focus: origin };
    const tactical = { position: { x: 0, y: 4, z: 4 }, focus: origin };
    const halfway = rig.step("tactical", 0.15, follow, tactical, (focus, desired) => {
      expect(focus).toEqual(origin);
      expect(desired).toEqual({ x: 0, y: 2, z: 4 });
      return 2;
    });
    expect(Math.hypot(halfway.position.y, halfway.position.z)).toBeCloseTo(1.65);
    expect(rig.step("follow", 0.15, follow, tactical)).toEqual(follow);
  });
});
