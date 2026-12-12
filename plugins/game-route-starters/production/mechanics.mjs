// Renderer-independent first-level simulation. Coordinates are in blueprint units.
export function createLevel(genre, rules) {
  const r = structuredClone(rules);
  const state = { phase: "playing", time: 0, ...r, used: [], wave: 0, remaining: 0, first: null, cooldown: 0 };
  const finish = (won) => {
    state.phase = won ? "won" : "lost";
  };
  const near = (x, y, point) => Math.hypot(x - point[0], y - point[1]) <= r.radius;
  function action(kind, x, y) {
    if (state.phase !== "playing") return;
    const s = state;
    switch (genre) {
      case "towerDefense":
        if (kind === "place" && Number.isInteger(x) && x >= 0 && !s.used.includes(x) && s.coins >= r.cost) {
          s.coins -= r.cost;
          s.used.push(x);
        }
        if (kind === "wave" && !s.remaining && s.wave < r.waves.length) s.remaining = r.waves[s.wave++];
        if (s.remaining && ["leak", "kill"].includes(kind)) {
          s.remaining--;
          if (kind === "leak") s.baseHP--;
          else s.coins += 5;
          if (!s.baseHP) finish(false);
          else if (!s.remaining && s.wave === r.waves.length) finish(true);
        }
        break;
      case "miniatureWorld":
        if (kind !== "interact") return;
        r.landmarks.forEach((point, i) => {
          if (near(x, y, point) && !s.used.includes(i)) s.used.push(i);
        });
        if (s.used.length === r.landmarks.length && near(x, y, r.gate)) finish(true);
        break;
      case "cardPuzzle":
        if (
          kind !== "reveal" ||
          !Number.isInteger(x) ||
          x < 0 ||
          x >= r.deck.length ||
          s.used.includes(x) ||
          s.first === x
        )
          return;
        if (s.first === null) {
          s.first = x;
          return;
        }
        if (r.deck[x] === r.deck[s.first]) s.used.push(x, s.first);
        s.first = null;
        s.turns--;
        if (s.used.length === r.deck.length || !s.turns) finish(s.used.length === r.deck.length);
        break;
      case "actionRoguelike":
        if (kind === "dodge" && !s.cooldown) s.cooldown = 1;
        if (kind === "hit" && s.cooldown <= 1 - r.dodgeSeconds) s.hp -= 10;
        if (kind === "upgrade" && !s.used.length) {
          s.damage += 5;
          s.used.push(1);
        }
        if (kind === "attack" && s.time >= r.duration && s.used.length && !s.attackCd) {
          s.eliteHP -= s.damage;
          s.attackCd = 0.25;
        }
        if (s.hp <= 0 || s.eliteHP <= 0) finish(s.hp > 0);
        break;
      case "isometricStrategy": {
        if (kind !== "build" || ![x, y].every((v) => Number.isInteger(v) && v >= 0 && v < r.size)) return;
        const cells = [r.start, ...s.used];
        if (
          cells.some(([a, b]) => a === x && b === y) ||
          !cells.some(([a, b]) => Math.abs(a - x) + Math.abs(b - y) === 1)
        )
          return;
        s.used.push([x, y]);
        s.supply--;
        if (r.settlements.every(([a, b]) => s.used.some(([i, j]) => i === a && j === b))) finish(true);
        else if (!s.supply) finish(false);
        break;
      }
    }
  }
  function step(dt) {
    if (state.phase !== "playing" || !Number.isFinite(dt) || dt <= 0) return;
    state.time += dt;
    state.cooldown = Math.max(0, state.cooldown - dt);
    state.attackCd = Math.max(0, (state.attackCd || 0) - dt);
  }
  return { state, step, action };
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
