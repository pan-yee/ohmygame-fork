import { TowerDefenseEngine } from "../../../packages/game-sdk/src/tower-defense.ts";
import {
  DioramaAdventureController,
  adventureCameraDistance,
} from "../../../packages/game-sdk/src/diorama-adventure.ts";

// Bundled into starter/mechanics.mjs at project creation. All positions use ground-plane units.
// Window input adapters call action(), then drive step(seconds) from the game clock.
const point = ([x, z]) => ({ x, z });
const validPoint = (x, z) => Number.isFinite(x) && Number.isFinite(z);
const clamp = (n, max) => Math.max(0, Math.min(n, max));

function towerDefense(s, r) {
  if (!(r.enemy.rewardGold > 0)) throw new RangeError("Enemies must grant a positive gold reward.");
  const td = new TowerDefenseEngine({
    initialGold: r.coins,
    baseHp: r.baseHP,
    waypoints: r.path.map(point),
    slots: r.slots.map((position, i) => ({ id: String(i), ...point(position) })),
    towers: [{ id: "sentry", name: "Sentry", ...r.tower, cost: r.cost }],
    waves: r.waves.map((count, index) => [{
      ...r.enemy, count, hp: r.enemy.hp + index * r.hpPerWave,
    }]),
  });
  Object.assign(s, { wave: 0, remaining: 0, kills: 0, shots: [], towerLevel: 0, towers: td.towers, enemies: td.enemies });
  function sync() {
    s.coins = td.gold;
    s.baseHP = td.baseHp;
    s.used = td.towers.map(t => Number(t.slotId));
    s.towerLevel = Math.max(0, ...td.towers.map(t => t.level));
    if (td.phase === "victory") s.phase = "won";
    if (td.phase === "defeat") s.phase = "lost";
  }
  return {
    action(kind, slot) {
      if (kind === "wave" && td.startNextWave()) {
        s.remaining = r.waves[s.wave++];
      } else if (Number.isSafeInteger(slot) && slot >= 0 && slot < r.slots.length) {
        if (kind === "place") td.buildTower(String(slot), "sentry");
        if (kind === "upgrade") td.upgradeTower(String(slot));
      }
      sync();
    },
    step(dt) {
      const { shots, waveCleared } = td.step(dt);
      const kills = (td.gold - s.coins) / r.enemy.rewardGold;
      s.kills += kills;
      s.remaining = waveCleared ? 0 : s.remaining - kills - (s.baseHP - td.baseHp);
      s.shots = shots;
      sync();
    },
  };
}

function miniatureWorld(s, r) {
  const trigger = (position, index) => ({
    id: String(index), label: String(index), y: 0, radius: r.radius, ...point(position),
  });
  const scene = new DioramaAdventureController(r.landmarks.map(trigger), trigger(r.gate, "gate"));
  Object.assign(s, { playerX: r.gate[0], playerZ: r.gate[1], yaw: 0, collected: 0, gateOpen: false });
  const camera = () => {
    const dx = Math.sin(s.yaw), dz = Math.cos(s.yaw);
    let nearest;
    for (const [x, z, radius] of r.obstacles) {
      const ox = x - s.playerX, oz = z - s.playerZ;
      const along = dx * ox + dz * oz;
      const chord = radius ** 2 - (ox * dz - oz * dx) ** 2;
      if (along > 0 && chord >= 0) nearest = Math.min(nearest ?? Infinity, along - Math.sqrt(chord));
    }
    s.cameraDistance = adventureCameraDistance(r.cameraDistance, nearest, r.clearance);
  };
  camera();
  return {
    action(kind, x, z) {
      if (kind === "orbit" && Number.isFinite(x)) {
        s.yaw = x;
        camera();
      }
      // Optional interaction coordinates must pass the same swept collision test as movement.
      if (kind === "move" || (kind === "interact" && (x !== undefined || z !== undefined))) {
        if (!validPoint(x, z) || x < 0 || z < 0 || x > r.size || z > r.size) return;
        const dx = x - s.playerX, dz = z - s.playerZ;
        const length2 = dx ** 2 + dz ** 2;
        for (const [ox, oz, radius] of r.obstacles) {
          const t = clamp(((ox - s.playerX) * dx + (oz - s.playerZ) * dz) / (length2 || 1), 1);
          if (Math.hypot(s.playerX + dx * t - ox, s.playerZ + dz * t - oz) <= radius + r.clearance) return;
        }
        s.playerX = x;
        s.playerZ = z;
        camera();
      }
      if (kind === "interact") {
        const hud = scene.update({ x: s.playerX, y: 0, z: s.playerZ });
        s.used.push(...hud.newlyCollectedIds.map(Number));
        s.collected = hud.collectedCount;
        s.gateOpen = hud.collectedCount === hud.totalCount;
        if (hud.completed) s.phase = "won";
      }
    },
  };
}

function cardPuzzle(s, r) {
  Object.assign(s, { first: null, second: null, matched: 0, cooldown: 0 });
  return {
    action(kind, index) {
      if (kind !== "reveal" || s.cooldown || !Number.isSafeInteger(index) ||
        index < 0 || index >= r.deck.length || s.used.includes(index) || s.first === index) return;
      if (s.first === null) {
        s.first = index;
        return;
      }
      if (r.deck[index] === r.deck[s.first]) {
        s.used.push(index, s.first);
        s.matched++;
        s.first = null;
      } else {
        s.second = index;
        s.cooldown = r.mismatchSeconds;
      }
      s.turns--;
      if (s.used.length === r.deck.length) s.phase = "won";
      else if (s.turns === 0) s.phase = "lost";
    },
    step(dt) {
      s.cooldown = Math.max(0, s.cooldown - dt);
      if (!s.cooldown && s.second !== null) s.first = s.second = null;
    },
  };
}

function actionRoguelike(s, r) {
  Object.assign(s, {
    playerX: r.size / 2, playerZ: r.size / 2, enemyZ: r.size / 2, upgrades: 0, charges: r.startingUpgrades,
    elite: false, hits: 0, staggers: 0, dodges: 0, counterattacks: 0, attackCd: 0, cooldown: 0, invulnerable: false,
  });
  function spawn(elite) {
    s.elite = elite;
    s.enemyX = s.playerX + (s.playerX < r.size / 2 ? 1 : -1) * r.spawnDistance;
    s.enemyZ = s.playerZ;
    s.enemyHP = elite ? r.eliteHP : r.scoutHP;
    s.enemyMode = "chase";
    s.enemyTimer = 0;
  }
  spawn(r.duration === 0);
  const distance = () => Math.hypot(s.enemyX - s.playerX, s.enemyZ - s.playerZ);
  function hit() {
    if (s.invulnerable) {
      s.dodges++;
      return;
    }
    s.hp = Math.max(0, s.hp - r.contactDamage);
    if (s.hp === 0) s.phase = "lost";
  }
  function tick(dt) {
    s.attackCd = Math.max(0, s.attackCd - dt);
    s.cooldown = Math.max(0, s.cooldown - dt);
    s.invulnerable = s.cooldown > r.dodgeCooldown - r.dodgeSeconds + 1e-9;
    s.enemyTimer = Math.max(0, s.enemyTimer - dt);
    if (s.enemyTimer > 1e-9) return;
    if (s.enemyMode === "dead") {
      spawn(false);
    } else if (s.enemyMode === "windup") {
      s.counterattacks++;
      if (distance() <= r.contactRange) hit();
      s.enemyMode = "recover";
      s.enemyTimer = s.elite ? r.eliteRecovery : r.scoutRecovery;
    } else {
      const d = distance();
      if (d <= r.contactRange) {
        s.enemyMode = "windup";
        s.enemyTimer = r.windup;
      } else {
        s.enemyMode = "chase";
        const t = Math.min(1, dt * r.pursuitSpeed / d);
        s.enemyX += (s.playerX - s.enemyX) * t;
        s.enemyZ += (s.playerZ - s.enemyZ) * t;
      }
    }
  }
  return {
    action(kind, x, z) {
      if (kind === "move" && validPoint(x, z)) {
        s.playerX = clamp(x, r.size);
        s.playerZ = clamp(z, r.size);
      }
      if (kind === "dodge" && s.cooldown <= 1e-9) {
        s.cooldown = r.dodgeCooldown;
        s.invulnerable = true;
      }
      if (kind === "hit") hit();
      if (kind === "upgrade" && s.charges > 0 && s.upgrades < r.maxUpgrades) {
        s.charges--;
        s.upgrades++;
        s.damage += r.damagePerUpgrade;
        s.used.push(s.upgrades);
      }
      if (kind !== "attack" || s.attackCd > 1e-9 || s.enemyMode === "dead") return;
      s.attackCd = r.attackCooldown;
      const d = distance();
      if (d > r.range) return;
      s.hits++;
      s.enemyHP = Math.max(0, s.enemyHP - s.damage);
      if (s.elite) s.eliteHP = s.enemyHP;
      if (!s.enemyHP) {
        s.enemyMode = "dead";
        s.enemyTimer = r.respawnSeconds;
        if (s.elite) s.phase = "won";
        else s.charges++;
      } else {
        s.staggers++;
        s.enemyMode = "stagger";
        s.enemyTimer = r.stagger;
        const dx = d ? (s.enemyX - s.playerX) / d : 1;
        const dz = d ? (s.enemyZ - s.playerZ) / d : 0;
        s.enemyX = clamp(s.enemyX + dx * r.knockback, r.size);
        s.enemyZ = clamp(s.enemyZ + dz * r.knockback, r.size);
      }
    },
    step(dt) {
      // Short subdivisions keep telegraphs, approach and impact ordered across slow frames.
      let left = dt;
      while (left > 1e-9 && s.phase === "playing") {
        const slice = Math.min(left, 1 / 60);
        tick(slice);
        left -= slice;
        if (!s.elite && s.phase === "playing" && s.time - left + 1e-9 >= r.duration) spawn(true);
      }
    },
  };
}

function isometricStrategy(s, r) {
  Object.assign(s, { zoom: 1, selected: null, turn: 1, builtCount: 0, connected: 0 });
  const inGrid = (x, z) => [x, z].every(v => Number.isSafeInteger(v) && v >= 0 && v < r.size);
  const includes = (cells, x, z) => cells.some(([a, b]) => a === x && b === z);
  const height = (x, z) => r.elevations.find(([a, b]) => a === x && b === z)?.[2] ?? 0;
  const project = (x, z) => [
    (x - z) * r.tileWidth * s.zoom / 2,
    (x + z - 2 * height(x, z)) * r.tileHeight * s.zoom / 2,
  ];
  // Ground-contact depth, then stable ID, independent of insertion order.
  const depthOrder = (actors) => [...actors].sort((a, b) =>
    a.x + a.z - b.x - b.z || String(a.id).localeCompare(String(b.id)));
  return {
    project, depthOrder,
    action(kind, x, z) {
      if (kind === "endTurn") s.turn++;
      if (kind === "zoom" && Number.isFinite(x) && x > 0) s.zoom = x;
      if (kind === "pick" && validPoint(x, z)) {
        // Render coordinates relative to the map origin; pick the foremost visible diamond.
        const a = x / (s.zoom * r.tileWidth), b = z / (s.zoom * r.tileHeight);
        const candidates = [[Math.round(a + b), Math.round(b - a)], ...r.elevations];
        const hit = candidates.filter(([u, v]) => {
          if (!inGrid(u, v)) return false;
          const [px, py] = project(u, v);
          return Math.abs(px - x) / r.tileWidth + Math.abs(py - z) / r.tileHeight <= s.zoom / 2;
        }).sort(([u, v], [m, n]) => m + n - (u + v))[0];
        s.selected = hit ? [hit[0] || 0, hit[1] || 0] : null;
      }
      if (kind !== "build" || !s.supply) return;
      if (x === undefined && z === undefined && s.selected) [x, z] = s.selected;
      if (!inGrid(x, z) || includes(r.blocked, x, z)) return;
      const cells = [r.start, ...s.used];
      if (includes(cells, x, z) || !cells.some(([a, b]) =>
        Math.abs(a - x) + Math.abs(b - z) === 1 && Math.abs(height(a, b) - height(x, z)) <= r.maxClimb,
      )) return;
      s.used.push([x, z]);
      s.supply--;
      s.builtCount++;
      s.connected = r.settlements.filter(([u, v]) => includes(s.used, u, v)).length;
      if (s.connected === r.settlements.length) s.phase = "won";
      else if (!s.supply) s.phase = "lost";
    },
  };
}

const factories = { towerDefense, miniatureWorld, cardPuzzle, actionRoguelike, isometricStrategy };

export function createLevel(genre, rules) {
  if (!Object.hasOwn(factories, genre)) throw new RangeError("Unknown gameplay template");
  const initial = structuredClone(rules);
  const state = {};
  let game;
  function restart() {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, structuredClone(initial), { phase: "playing", time: 0, used: [] });
    game = factories[genre](state, initial);
  }
  restart();
  return {
    state,
    action(kind, x, z) {
      if (kind === "restart") restart();
      else if (state.phase === "playing") game.action(kind, x, z);
    },
    step(dt) {
      if (state.phase !== "playing" || !(dt > 0) || !Number.isFinite(dt)) return;
      const elapsed = Math.min(dt, genre === "towerDefense" ? 0.25 : 120);
      state.time += elapsed;
      game.step?.(elapsed);
    },
    ...(game.project && { project: game.project, depthOrder: game.depthOrder }),
  };
}

// Trigger only after user input. Reuse one AudioContext for the entire scene.
export function feedback(audio, kind, intensity = 1) {
  const t = audio.currentTime,
    osc = audio.createOscillator(),
    gain = audio.createGain();
  const [start, end] = { hit: [150, 42], collect: [480, 960], dodge: [320, 70], win: [440, 880] }[kind] ?? [
    300, 220,
  ];
  osc.frequency.setValueAtTime(start, t);
  osc.frequency.exponentialRampToValueAtTime(end, t + 0.14);
  gain.gain.setValueAtTime(Math.max(0.001, Math.min(1, intensity) * 0.12), t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
  osc.connect(gain).connect(audio.destination);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(t);
  osc.stop(t + 0.2);
  return { recoil: 0.12, flash: 0.06, shake: Math.min(1, intensity) * 0.08 };
}
