export interface TdPoint { x: number; z: number }
export interface TdSlot extends TdPoint { id: string }
export interface TowerStats {
  cost: number;
  range: number;
  cooldownSec: number;
  damage: number;
  slowRatio?: number;
  projectileTravelSec?: number;
}
export interface TowerBlueprint extends TowerStats {
  id: string;
  name: string;
  upgrades?: readonly TowerStats[];
}
export interface WaveEntry {
  enemyType: string;
  count: number;
  intervalSec: number;
  hp: number;
  speed: number;
  rewardGold: number;
}
export interface TdCard {
  id: string;
  damageMultiplier?: number;
  fireRateMultiplier?: number;
}
export interface TowerDefenseConfig {
  initialGold: number;
  baseHp: number;
  waypoints: readonly TdPoint[];
  slots: readonly TdSlot[];
  towers: readonly TowerBlueprint[];
  waves: readonly (readonly WaveEntry[])[];
  /** Offers by completed wave number, starting at one. */
  cardOffers?: Readonly<Record<number, readonly [TdCard, TdCard, TdCard]>>;
  projectileCapacity?: number;
}
export interface ActiveEnemy extends TdPoint {
  id: number;
  enemyType: string;
  hp: number;
  maxHp: number;
  speed: number;
  rewardGold: number;
  waypointIndex: number;
  slowTimer: number;
  slowRatio: number;
}
export interface PlacedTower {
  slotId: string;
  x: number;
  z: number;
  blueprint: TowerBlueprint;
  level: number;
  cooldownLeft: number;
  invested: number;
}
export interface ProjectileShot {
  fromX: number;
  fromZ: number;
  targetEnemyId: number;
  damage: number;
  slowRatio: number;
  travelSec: number;
}
export type TdPhase = "ready" | "wave" | "draft" | "victory" | "defeat";

const TICK = 0.05;
const TARGET_INTERVAL = 0.1;
const MAX_SPAWNS_PER_TICK = 256;
const finite = (value: number) => Number.isFinite(value);
const positive = (value: number) => finite(value) && value > 0;
const whole = (value: number) => Number.isSafeInteger(value) && value >= 0;
const unique = (items: readonly { id: string }[]) =>
  items.every(item => item.id.length > 0) && new Set(items.map(item => item.id)).size === items.length;
const distance = (a: TdPoint, b: TdPoint) => Math.hypot(a.x - b.x, a.z - b.z);
const validStats = (stats: TowerStats) => whole(stats.cost) && positive(stats.range) &&
  positive(stats.cooldownSec) && positive(stats.damage) && finite(stats.slowRatio ?? 0) &&
  (stats.slowRatio ?? 0) >= 0 && (stats.slowRatio ?? 0) < 1 &&
  finite(stats.projectileTravelSec ?? 0) && (stats.projectileTravelSec ?? 0) >= 0;

type Flight = Omit<ProjectileShot, "fromX" | "fromZ" | "travelSec"> & { left: number };

/** A fixed-step, renderer-independent simulation. X/Z are ground coordinates. */
export class TowerDefenseEngine {
  #config: TowerDefenseConfig;
  #enemies: ActiveEnemy[] = [];
  #towers: PlacedTower[] = [];
  #flights: Flight[];
  #aim = new WeakMap<PlacedTower, { target?: ActiveEnemy; searchIn: number }>();
  #gold: number;
  #baseHp: number;
  #phase: TdPhase = "ready";
  #wave = 0;
  #group = 0;
  #spawned = 0;
  #spawnIn = 0;
  #remainder = 0;
  #nextEnemyId = 1;
  #damageMultiplier = 1;
  #fireRateMultiplier = 1;

  constructor(config: TowerDefenseConfig) {
    const capacity = config.projectileCapacity ?? 128;
    if (!whole(config.initialGold) || !whole(config.baseHp) || config.baseHp === 0 ||
      config.waypoints.length < 2 || ![...config.waypoints, ...config.slots].every(p => finite(p.x) && finite(p.z)) ||
      !config.waypoints.some(p => distance(config.waypoints[0], p) > 0) ||
      !unique(config.slots) || !unique(config.towers) ||
      config.towers.some(t => !validStats(t) || t.upgrades?.some(s => !validStats(s))) ||
      !config.waves.length || config.waves.some(w => !w.length || w.some(e =>
        !e.enemyType || !whole(e.count) || !e.count || !positive(e.intervalSec) ||
        !positive(e.hp) || !positive(e.speed) || !whole(e.rewardGold))) ||
      Object.entries(config.cardOffers ?? {}).some(([wave, cards]) =>
        !/^[1-9]\d*$/.test(wave) || Number(wave) >= config.waves.length ||
        cards.length !== 3 || !unique(cards) || cards.some(c =>
          !positive(c.damageMultiplier ?? 1) || !positive(c.fireRateMultiplier ?? 1))) ||
      !whole(capacity) || capacity < 1 || capacity > 10_000)
      throw new RangeError("Invalid tower defense configuration.");
    this.#config = structuredClone(config);
    this.#gold = config.initialGold;
    this.#baseHp = config.baseHp;
    this.#flights = Array.from({ length: capacity }, () => ({ left: 0, targetEnemyId: 0, damage: 0, slowRatio: 0 }));
  }

  get gold(): number { return this.#gold; }
  get baseHp(): number { return this.#baseHp; }
  get phase(): TdPhase { return this.#phase; }
  get enemies(): readonly Readonly<ActiveEnemy>[] { return this.#enemies; }
  get towers(): readonly Readonly<PlacedTower>[] { return this.#towers; }
  getCurrentWaveNumber(): number { return Math.min(this.#wave + 1, this.#config.waves.length); }
  isAllWavesCleared(): boolean { return this.#phase === "victory"; }

  grantGold(amount: number): boolean {
    if (this.#terminal() || !whole(amount) || !whole(this.#gold + amount)) return false;
    this.#gold += amount;
    return true;
  }

  get cardChoices(): readonly TdCard[] {
    return this.#phase === "draft" ? structuredClone(this.#config.cardOffers?.[this.#wave] ?? []) : [];
  }

  chooseCard(id: string): boolean {
    const card = this.cardChoices.find(choice => choice.id === id);
    if (!card) return false;
    const damage = this.#damageMultiplier * (card.damageMultiplier ?? 1);
    const rate = this.#fireRateMultiplier * (card.fireRateMultiplier ?? 1);
    if (!positive(damage) || !positive(rate)) return false;
    this.#damageMultiplier = damage;
    this.#fireRateMultiplier = rate;
    this.#phase = "ready";
    return true;
  }

  startNextWave(): boolean {
    if (this.#phase !== "ready") return false;
    this.#phase = "wave";
    this.#group = this.#spawned = this.#spawnIn = this.#remainder = 0;
    return true;
  }

  buildTower(slotId: string, towerId: string): boolean {
    if (this.#terminal() || this.#towers.some(t => t.slotId === slotId)) return false;
    const slot = this.#config.slots.find(s => s.id === slotId);
    const blueprint = this.#config.towers.find(t => t.id === towerId);
    if (!slot || !blueprint || this.#gold < blueprint.cost) return false;
    this.#gold -= blueprint.cost;
    this.#towers.push({ slotId, x: slot.x, z: slot.z, blueprint, level: 1, cooldownLeft: 0, invested: blueprint.cost });
    return true;
  }

  upgradeTower(slotId: string): boolean {
    const tower = this.#towers.find(t => t.slotId === slotId);
    const next = tower?.blueprint.upgrades?.[tower.level - 1];
    if (this.#terminal() || !tower || !next || this.#gold < next.cost) return false;
    this.#gold -= next.cost;
    tower.invested += next.cost;
    tower.level++;
    return true;
  }

  sellTower(slotId: string): boolean {
    const index = this.#towers.findIndex(t => t.slotId === slotId);
    if (this.#terminal() || index < 0) return false;
    const [tower] = this.#towers.splice(index, 1);
    this.#gold += Math.floor(tower.invested / 2);
    return true;
  }

  /** Seconds. A single call advances at most 250 ms after a paused tab. */
  step(dt: number): { shots: ProjectileShot[]; waveCleared: boolean; gameOver: boolean } {
    if (!finite(dt) || dt < 0) throw new RangeError("Delta time must be finite and nonnegative.");
    const shots: ProjectileShot[] = [];
    const wave = this.#wave;
    if (this.#phase === "wave") this.#remainder += Math.min(dt, 0.25);
    while (this.#phase === "wave" && this.#remainder + 1e-9 >= TICK) {
      this.#remainder -= TICK;
      this.#tick(shots);
    }
    return { shots, waveCleared: wave !== this.#wave, gameOver: this.#phase === "defeat" };
  }

  #terminal(): boolean { return this.#phase === "victory" || this.#phase === "defeat"; }

  #tick(shots: ProjectileShot[]): void {
    const wave = this.#config.waves[this.#wave];
    for (let count = 0; count < MAX_SPAWNS_PER_TICK && wave[this.#group] && this.#spawnIn <= 1e-9; count++) {
      const group = wave[this.#group];
      this.#enemies.push({ ...this.#config.waypoints[0], id: this.#nextEnemyId++, enemyType: group.enemyType,
        hp: group.hp, maxHp: group.hp, speed: group.speed, rewardGold: group.rewardGold,
        waypointIndex: 1, slowRatio: 0, slowTimer: 0 });
      this.#spawnIn += group.intervalSec;
      if (++this.#spawned === group.count) { this.#group++; this.#spawned = 0; }
    }
    this.#spawnIn -= TICK;
    for (const flight of this.#flights) {
      if (flight.left <= 0) continue;
      flight.left -= TICK;
      if (flight.left <= 1e-9) { flight.left = 0; this.#hit(flight); }
    }
    for (let index = this.#enemies.length - 1; index >= 0; index--) {
      if (!this.#move(this.#enemies[index])) continue;
      this.#enemies.splice(index, 1);
      if (--this.#baseHp === 0) { this.#phase = "defeat"; return; }
    }
    for (const tower of this.#towers) {
      if (tower.cooldownLeft > 0) tower.cooldownLeft -= TICK;
      this.#updateTower(tower, shots);
    }
    if (this.#group === wave.length && !this.#enemies.length) {
      for (const flight of this.#flights) flight.left = 0;
      this.#wave++;
      this.#phase = this.#wave === this.#config.waves.length ? "victory" :
        this.#config.cardOffers?.[this.#wave] ? "draft" : "ready";
    }
  }

  #move(enemy: ActiveEnemy): boolean {
    const slowTime = Math.min(enemy.slowTimer, TICK);
    let budget = enemy.speed * (TICK - slowTime * enemy.slowRatio);
    enemy.slowTimer -= slowTime;
    for (let target = this.#config.waypoints[enemy.waypointIndex]; target; target = this.#config.waypoints[++enemy.waypointIndex]) {
      const length = distance(enemy, target);
      if (length > budget) {
        enemy.x += (target.x - enemy.x) * budget / length;
        enemy.z += (target.z - enemy.z) * budget / length;
        return false;
      }
      enemy.x = target.x;
      enemy.z = target.z;
      budget -= length;
    }
    return true;
  }

  #updateTower(tower: PlacedTower, shots: ProjectileShot[]): void {
    const stats = tower.blueprint.upgrades?.[tower.level - 2] ?? tower.blueprint;
    let aim = this.#aim.get(tower);
    if (!aim) {
      aim = { searchIn: 0 };
      this.#aim.set(tower, aim);
    }
    aim.searchIn -= TICK;
    if (aim.searchIn <= 1e-9) {
      aim.target = this.#findTarget(tower, stats.range);
      aim.searchIn = TARGET_INTERVAL;
    }
    if (tower.cooldownLeft > 1e-9) return;
    const target = aim.target;
    if (!target || target.hp <= 0 || target.waypointIndex >= this.#config.waypoints.length ||
      distance(target, tower) > stats.range || !this.#fire(tower, target, stats, shots)) {
      tower.cooldownLeft = 0;
      return;
    }
    tower.cooldownLeft += Math.max(TICK, stats.cooldownSec / this.#fireRateMultiplier);
  }

  #findTarget(tower: PlacedTower, range: number): ActiveEnemy | undefined {
    let target: ActiveEnemy | undefined;
    let closestToBend = Infinity;
    for (const enemy of this.#enemies) {
      if (distance(enemy, tower) > range) continue;
      const remaining = distance(enemy, this.#config.waypoints[enemy.waypointIndex]);
      if (!target || enemy.waypointIndex > target.waypointIndex ||
        (enemy.waypointIndex === target.waypointIndex && remaining < closestToBend)) {
        target = enemy;
        closestToBend = remaining;
      }
    }
    return target;
  }

  #fire(tower: PlacedTower, target: ActiveEnemy, stats: TowerStats, shots: ProjectileShot[]): boolean {
    const travelSec = stats.projectileTravelSec ?? 0;
    const flight = travelSec > 0 ? this.#flights.find(candidate => candidate.left === 0) : undefined;
    if (travelSec > 0 && !flight) return false;
    const shot = { fromX: tower.x, fromZ: tower.z, targetEnemyId: target.id,
      damage: stats.damage * this.#damageMultiplier, slowRatio: stats.slowRatio ?? 0, travelSec };
    if (flight) Object.assign(flight, { left: travelSec, targetEnemyId: shot.targetEnemyId, damage: shot.damage, slowRatio: shot.slowRatio });
    else this.#hit(shot);
    shots.push(shot);
    return true;
  }

  #hit(shot: Pick<ProjectileShot, "targetEnemyId" | "damage" | "slowRatio">): void {
    const index = this.#enemies.findIndex(enemy => enemy.id === shot.targetEnemyId);
    if (index < 0) return;
    const enemy = this.#enemies[index];
    enemy.hp -= shot.damage;
    if (shot.slowRatio > 0) {
      enemy.slowRatio = enemy.slowTimer > 0 ? Math.max(enemy.slowRatio, shot.slowRatio) : shot.slowRatio;
      enemy.slowTimer = 1.5;
    }
    if (enemy.hp > 0) return;
    this.#gold += enemy.rewardGold;
    this.#enemies.splice(index, 1);
  }
}
