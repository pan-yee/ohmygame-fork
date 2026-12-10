import { describe, expect, it } from "vitest";
import { TowerDefenseEngine, type TowerDefenseConfig } from "../packages/game-sdk/src/tower-defense.js";

const group = { enemyType: "scout", count: 1, intervalSec: 0.1, hp: 2, speed: 20, rewardGold: 3 };
const config: TowerDefenseConfig = {
  initialGold: 6,
  baseHp: 1,
  waypoints: [{ x: 0, z: 0 }, { x: 0.25, z: 0 }, { x: 0.25, z: 0 }, { x: 0.25, z: 0.75 }],
  slots: [{ id: "slot", x: 0, z: 1 }],
  towers: [{ id: "tower", name: "Tower", cost: 4, range: 5, cooldownSec: 0.2, damage: 1,
    upgrades: [{ cost: 3, range: 5, cooldownSec: 0.2, damage: 2 }] }],
  waves: [[group]],
};

describe("tower defense SDK", () => {
  it("carries movement across route bends and duplicate waypoints, and stops on defeat", () => {
    const engine = new TowerDefenseEngine(config);
    expect(engine.startNextWave()).toBe(true);
    expect(engine.step(0.025).gameOver).toBe(false);
    const result = engine.step(0.025);
    expect(result).toMatchObject({ gameOver: true, waveCleared: false });
    expect(engine.baseHp).toBe(0);
    expect(engine.enemies).toHaveLength(0);
    expect(engine.startNextWave()).toBe(false);
    expect(engine.buildTower("slot", "tower")).toBe(false);
  });

  it("rejects illegal placements and unaffordable upgrades without changing gold", () => {
    const engine = new TowerDefenseEngine(config);
    expect(engine.buildTower("missing", "tower")).toBe(false);
    expect(engine.buildTower("slot", "missing")).toBe(false);
    expect(engine.gold).toBe(6);
    expect(engine.buildTower("slot", "tower")).toBe(true);
    expect(engine.upgradeTower("slot")).toBe(false);
    expect(engine.gold).toBe(2);
    expect(engine.sellTower("slot")).toBe(true);
    expect(engine.gold).toBe(4);
    expect(engine.sellTower("slot")).toBe(false);
  });

  it("reuses a bounded projectile pool and applies damage only on impact", () => {
    const tower = { ...config.towers[0], projectileTravelSec: 0.2, cooldownSec: 0.1, slowRatio: 0.25 };
    const engine = new TowerDefenseEngine({ ...config, projectileCapacity: 1,
      waypoints: [{ x: 0, z: 0 }, { x: 10, z: 0 }], towers: [tower], waves: [[{ ...group, speed: 1 }]] });
    engine.buildTower("slot", "tower");
    engine.startNextWave();
    expect(engine.step(0.05).shots).toHaveLength(1);
    expect(engine.step(0.15).shots).toHaveLength(0);
    expect(engine.enemies[0].hp).toBe(2);
    expect(engine.step(0.05).shots).toHaveLength(1);
    expect(engine.enemies[0]).toMatchObject({ hp: 1, slowRatio: 0.25 });
    expect(engine.step(0.2).waveCleared).toBe(true);
    expect(engine.gold).toBe(5);
    expect(engine.isAllWavesCleared()).toBe(true);
  });
});
