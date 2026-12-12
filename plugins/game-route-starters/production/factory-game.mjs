import * as T from "three";
import { createLevel, feedback } from "./mechanics.mjs";
import recipes from "./recipes.json";

const {
  title,
  seed,
  route: { genre, rendering, locale },
  waves,
} = JSON.parse(document.querySelector("#brief").textContent);
const tr = (cn, en) => (locale === "zh-CN" ? cn : en);
const td = genre === "towerDefense",
  world = genre === "miniatureWorld",
  cards = genre === "cardPuzzle",
  arena = genre === "actionRoguelike",
  roads = genre === "isometricStrategy";
const rules = structuredClone(recipes[genre].rules);
let rand = seed;
function random() {
  rand = (Math.imul(rand, 1664525) + 1013904223) >>> 0;
  return rand / 4294967296;
}
if (cards)
  for (let i = rules.deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rules.deck[i], rules.deck[j]] = [rules.deck[j], rules.deck[i]];
  }
if (td) {
  rules.waves = Array.from({ length: waves }, (_, i) => 4 + Math.min(8, i * 2));
  rules.hpPerWave = 4;
}
if (world) rules.landmarks[0][0] += Math.floor(random() * 2);
if (arena) rules.scoutHP += Math.floor(random() * 12);
if (roads) rules.settlements[2][0] = 5 + Math.floor(random() * 2);
window.onFactoryRules?.(structuredClone(rules));
const level = createLevel(genre, rules),
  s = level.state;
const $ = (id) => document.getElementById(id);
document.title = $("title").textContent = title;
$("hint").textContent = {
  towerDefense: tr(
    "点选金色基座建塔，再点升级。守住灯塔。",
    "Tap gold pads to build, tap again to upgrade. Protect the beacon.",
  ),
  miniatureWorld: tr(
    "绕开岩石，收集三颗星晶，返回发光的门。",
    "Avoid rocks, gather three crystals, then return to the portal.",
  ),
  cardPuzzle: tr(
    "翻开两张相同图案的卡牌，配齐四对。",
    "Reveal matching symbols. Find all four pairs.",
  ),
  actionRoguelike: tr(
    "点击移动，靠近后攻击。躲开红色预警，击败精英。",
    "Tap to move. Attack up close, dodge red warnings and beat the elite.",
  ),
  isometricStrategy: tr(
    "点击相邻的浅色地块铺路，连接三座金色小镇。",
    "Build on adjacent light tiles to link the three gold towns.",
  ),
}[genre];
const scene = new T.Scene(),
  renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
const stage = $("stage");
stage.prepend(renderer.domElement);
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
const flat = rendering === "2D",
  iso = rendering === "2.5D";
const camera =
  flat || iso
    ? new T.OrthographicCamera()
    : new T.PerspectiveCamera(34, 1, 0.1, 500);
const size = td ? 8 : cards ? 6 : roads ? 7 : rules.size,
  center = size / 2;
const sun = new T.DirectionalLight(0xffedc9, 2);
sun.position.set(-5, 12, 6);
scene.add(sun, new T.HemisphereLight(0xfffaff, 0xb6d2f0, 1.65));
function resize() {
  const w = stage.clientWidth,
    h = stage.clientHeight,
    aspect = w / h;
  renderer.setSize(w, h);
  const span =
    ((size + 1.7) * (iso ? 1.46 : flat ? 1 : 1.35)) / Math.min(1, aspect);
  const d = flat || iso ? 32 : span * 1.7;
  camera.position.set(
    center + (iso ? 1 : flat ? 0 : 0.32) * d,
    d * (flat ? 1 : iso ? 1 : 0.88),
    center + d * (flat ? 0.0001 : iso ? 1 : 0.62),
  );
  camera.lookAt(center, 0, center);
  Object.assign(camera, {
    aspect,
    left: (-span * aspect) / 2,
    right: (span * aspect) / 2,
    top: span / 2,
    bottom: -span / 2,
  });
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
new ResizeObserver(resize).observe(stage);
resize();
const shapes = {
  ring: new T.TorusGeometry(0.48, 0.025, 6, 36),
  block: new T.BoxGeometry(),
  gem: new T.OctahedronGeometry(0.62),
  disc: new T.CylinderGeometry(0.5, 0.5, 1, 24),
  peak: new T.ConeGeometry(0.62, 1, 6),
  ball: new T.SphereGeometry(0.5, 14, 10),
};
const colors = new Map(),
  pool = [];
let count = 0;
const teal = 0x53e3ce,
  gold = 0xffc865,
  red = 0xff686c,
  ink = 0x183451,
  cream = 0xfff5ce;
const ground = [0x306778, 0x3e596d, 0x475580, 0x296864][seed % 4];
function draw(shape, x, z, y, w, h, b, color) {
  if (!colors.has(color))
    colors.set(color, new T.MeshStandardMaterial({ color, roughness: 0.85 }));
  let mesh = pool[count++];
  if (!mesh) {
    mesh = new T.Mesh(shapes[shape], colors.get(color));
    pool.push(mesh);
    scene.add(mesh);
  }
  mesh.rotation.set(0, 0, 0);
  mesh.visible = true;
  mesh.geometry = shapes[shape];
  mesh.material = colors.get(color);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, b);
  return mesh;
}
const pad = (x, z, c, r = 0.85) => draw("disc", x, z, 0.09, r, 0.12, r, c);
const targets = new Map();
let audio;
function action(kind, x, z) {
  if (!audio && window.AudioContext) audio = new AudioContext();
  if (audio)
    feedback(
      audio,
      kind === "attack" ? "hit" : kind === "reveal" ? "collect" : kind,
      0.25,
    );
  level.action(kind, x, z);
}
function button(parent, key, label, fn) {
  const el = document.createElement("button");
  el.id = key;
  el.textContent = label;
  el.onclick = fn;
  parent.append(el);
  return el;
}
function target(key, x, z, y, fn, label = "", width = 0.86) {
  if (!targets.has(key)) targets.set(key, button(stage, key, label, fn));
  const el = targets.get(key);
  const v = new T.Vector3(x, y, z).project(camera);
  el.style.left = (v.x + 1) * 50 + "%";
  el.style.top = (1 - v.y) * 50 + "%";
  el.style.width = el.style.height =
    Math.max(
      23,
      (Math.min(stage.clientWidth, stage.clientHeight) * width) /
        ((size + 2) * (flat ? 1 : 1.38)),
    ) + "px";
  if (el.textContent !== label) el.textContent = label;
  el.setAttribute("aria-label", key);
}
const control = (key, text) =>
  button($("controls"), key, text, () => action(key));
control("restart", tr("重开", "Restart"));
if (td) control("wave", tr("开始波次", "Start wave"));
if (arena) {
  control("attack", tr("攻击", "Attack"));
  control("dodge", tr("闪避", "Dodge"));
  control("upgrade", tr("强化", "Upgrade"));
}
if (world || arena)
  renderer.domElement.onclick = (e) => {
    const ray = new T.Raycaster(),
      r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(
      {
        x: ((e.clientX - r.left) / r.width) * 2 - 1,
        y: 1 - ((e.clientY - r.top) / r.height) * 2,
      },
      camera,
    );
    const v = ray.ray.intersectPlane(
      new T.Plane(new T.Vector3(0, 1, 0), 0),
      new T.Vector3(),
    );
    if (v) action("move", v.x, v.z);
  };
const glints = Array.from({ length: 36 }, () => [
  random() * size,
  random() * size,
  random(),
]);
function ring(x, z, r, c, y = 0.045) {
  draw("ring", x, z, y, r, r, r, c).rotation.x = Math.PI / 2;
}
function pine(x, z, r) {
  draw("disc", x + 0.08, z + 0.1, 0.012, r * 1.4, 0.02, r, 0x194358);
  draw("block", x, z, 0.3 * r, 0.24 * r, 0.7 * r, 0.24 * r, 0x75443d);
  draw("peak", x, z, 0.86 * r, r, 1.3 * r, r, 0x177365);
  draw("peak", x, z, 1.3 * r, 0.76 * r, 1.18 * r, 0.76 * r, 0x64d698);
  draw("peak", x, z, 1.68 * r, 0.42 * r, 0.62 * r, 0.42 * r, 0xd1ed9d);
}
function house(x, z, r, color) {
  draw("block", x, z, 0.42 * r, 0.75 * r, 0.7 * r, 0.76 * r, cream);
  draw("block", x, z + 0.39 * r, 0.32 * r, 0.22 * r, 0.45 * r, 0.1 * r, ink);
  draw("peak", x, z, 0.92 * r, 1.12 * r, 0.64 * r, 1.12 * r, color);
  draw("disc", x, z, 1.28 * r, 0.18 * r, 0.19 * r, 0.18 * r, cream);
}
function scenery(time) {
  if (cards || roads) return;
  for (const [x, z, n] of glints) {
    draw(
      "block",
      x,
      z,
      0.011,
      0.12 + n * 0.14,
      0.012,
      0.06,
      n > 0.5 ? 0x498882 : 0x225760,
    ).rotation.y = n * 2;
  }
  if (arena) {
    for (const r of [4, 8, 15]) ring(center, center, r, 0x6e9b9b);
    for (let i = 0; i < 12; i++) {
      const angle = (Math.PI * i) / 6;
      draw(
        "gem",
        center + 7 * Math.sin(angle),
        center + 7 * Math.cos(angle),
        0.06,
        0.36,
        0.2,
        0.36,
        gold,
      );
    }
    if (s.attackCd > 0)
      ring(s.playerX, s.playerZ, (1 - s.attackCd / 0.3) * 5.5, cream, 0.25);
    return;
  }
  const grove = td
    ? [
        [0.2, 6],
        [1, 6.5],
        [0.5, 7.3],
        [5, 0.4],
        [5.8, 0.9],
        [7.4, 1.1],
        [7.8, 7.5],
        [4, 7.5],
        [2.8, 0.3],
      ]
    : [
        [0.4, 9],
        [1, 10],
        [1.9, 10.3],
        [2.1, 11.5],
        [9, 11.7],
        [10, 11],
        [11.5, 10],
        [11.6, 2],
        [10, 1.6],
        [9.6, 0.5],
        [7.8, 0.6],
        [0.2, 6],
        [0.8, 6.3],
      ];
  grove.forEach(([x, z], i) =>
    pine(x, z, (world ? 1 : 0.65) * (1 + (i % 3) * 0.23)),
  );
  if (world) {
    for (const [x, z, n] of glints.slice(0, 12)) {
      draw(
        "gem",
        x,
        z,
        0.7 + Math.sin(n * 6 + time) * 0.24,
        0.09,
        0.13,
        0.09,
        cream,
      );
    }
    house(3.6, 10.8, 1.5, red);
    house(11, 6, 1.1, gold);
  }
}
function hero(x, z, c) {
  pad(x, z, ink, 1.2);
  draw("ball", x, z, 0.6, 1, 1, 1, c);
  for (const dx of [-0.28, 0.28]) {
    draw("ball", x + dx, z + 0.16, 0.28, 0.38, 0.4, 0.4, ink);
    draw("peak", x + dx, z - 0.15, 1.07, 0.35, 0.55, 0.36, c);
  }
  draw("block", x, z + 0.31, 0.8, 0.7, 0.34, 0.37, ink);
  for (const k of [-0.17, 0.17])
    draw("ball", x + k, z + 0.48, 0.87, 0.13, 0.15, 0.15, cream);
}
function paint() {
  count = 0;
  const time = s.time;
  draw("block", center, center, -0.42, size + 1.35, 0.6, size + 1.35, ink);
  draw("block", center, center, -0.13, size + 1.25, 0.26, size + 1.25, ground);
  scenery(time);
  let status = "";
  if (td) {
    for (let i = 1; i < s.path.length; i++) {
      const [a, b] = s.path[i - 1],
        [x, z] = s.path[i];
      draw(
        "block",
        (x + a) / 2,
        (z + b) / 2,
        0.02,
        Math.abs(x - a) + 0.6,
        0.05,
        Math.abs(z - b) + 0.6,
        0xf1ce9e,
      );
    }
    house(8, 5, 1.05, red);
    for (const [x, z] of s.slots) ring(x, z, 1.32, cream, 0.12);
    for (const shot of s.shots) {
      const e = s.enemies.find((enemy) => enemy.id === shot.targetEnemyId);
      if (e) {
        const dx = e.x - shot.fromX,
          dz = e.z - shot.fromZ;
        draw(
          "block",
          e.x - dx / 2,
          e.z - dz / 2,
          0.48,
          Math.hypot(dx, dz),
          0.09,
          0.09,
          gold,
        ).rotation.y = -Math.atan2(dz, dx);
      }
    }
    s.slots.forEach(([x, z], i) => {
      const tower = s.towers.find((t) => t.slotId === String(i));
      pad(x, z, tower ? teal : gold, 1.12);
      if (tower) {
        draw("disc", x, z, 0.5, 0.86, 0.82, 0.86, ink);
        draw("gem", x, z, 1, 0.82, 0.88, 0.82, teal);
      }
      target(
        "slot" + i,
        x,
        z,
        0.7,
        () => action(s.used.includes(i) ? "upgrade" : "place", i),
        tower ? String(1 + tower.level) : "+",
        1.1,
      );
    });
    for (const e of s.enemies)
      draw("ball", e.x, e.z, 0.4, 0.68, 0.68, 0.68, red);
    $("wave").disabled = s.remaining > 0 || s.wave === waves;
    status =
      tr("波次 ", "Wave ") +
      s.wave +
      "/" +
      waves +
      "   ♥ " +
      s.baseHP +
      "   ◈ " +
      s.coins +
      "    " +
      tr("建塔 25", "Build 25");
  }
  if (world) {
    for (const [x, z, r] of s.obstacles)
      draw("peak", x, z, 1, r * 1.9, 2, r * 1.9, ink);
    [...s.landmarks, s.gate].forEach(([x, z], i) => {
      const gate = i === s.landmarks.length,
        got = s.used.includes(i);
      pad(x, z, got ? teal : ink, 1.7);
      ring(x, z, 2 + 0.11 * Math.sin(time * 3), gate ? teal : gold, 0.16);
      if (gate) {
        for (const dx of [-0.74, 0.74])
          draw("block", x + dx, z, 0.88, 0.26, 1.72, 0.4, cream);
        draw("block", x, z, 1.77, 1.88, 0.28, 0.48, s.gateOpen ? teal : gold);
      }
      if (!got && !gate)
        draw(
          gate ? "disc" : "gem",
          x,
          z,
          1 + 0.14 * Math.sin(time * 3 + i),
          1.2,
          1.6,
          1.2,
          gate ? (s.gateOpen ? teal : cream) : gold,
        ).rotation.y = time;
      target(
        "spot" + i,
        x,
        z,
        0.7,
        () => action("interact", x, z),
        gate ? "◎" : got ? "✓" : "",
        1.6,
      );
    });
    status = tr("已收集 ", "Collected ") + s.collected + "/3";
  }
  if (cards) {
    s.deck.forEach((v, i) => {
      const x = (i % 4) * 1.7 + 0.45,
        z = 1.45 + Math.floor(i / 4) * 3.1;
      const found = s.used.includes(i),
        up = found || s.first === i || s.second === i;
      draw(
        "block",
        x,
        z,
        0.2,
        1.48,
        0.36,
        2.48,
        found ? teal : up ? gold : ink,
      );
      draw("block", x, z, 0.41, 1.3, 0.08, 2.26, up ? cream : 0x627da6);
      if (!up) {
        for (const side of [-1, 1]) {
          draw("gem", x, z + side * 0.84, 0.49, 0.22, 0.13, 0.22, cream);
          draw("block", x, z + side * 0.65, 0.48, 0.92, 0.03, 0.04, gold);
        }
        ring(x, z, 0.97, cream, 0.5);
      }
      target(
        "card" + i,
        x,
        z,
        0.46,
        () => action("reveal", i),
        up ? ["", "★", "♣", "◆", "☀"][v] : "?",
        1.5,
      );
    });
    status =
      tr("配对 ", "Pairs ") +
      s.matched +
      "/4    " +
      tr("剩余次数 ", "Turns ") +
      s.turns;
  }
  if (arena) {
    if (s.enemyMode !== "dead") {
      if (s.enemyMode === "windup") pad(s.enemyX, s.enemyZ, red, 3);
      hero(
        s.enemyX,
        s.enemyZ,
        s.enemyMode === "stagger" ? cream : s.elite ? gold : red,
      );
    }
    $("upgrade").disabled = !s.charges || s.upgrades >= s.maxUpgrades;
    $("dodge").disabled = s.cooldown > 0;
    status =
      "♥ " +
      s.hp +
      "   " +
      tr("强化点 ", "Charges ") +
      s.charges +
      "   " +
      (s.elite
        ? tr("精英 ", "Elite ") + s.enemyHP
        : tr("精英倒计时 ", "Elite in ") + Math.ceil(s.duration - time) + "s");
  }
  if (world || arena) hero(s.playerX, s.playerZ, s.invulnerable ? cream : teal);
  if (roads) {
    const has = (list, x, z) => list.some(([a, b]) => a === x && b === z);
    const built = [s.start, ...s.used];
    for (let x = 0; x <= size; x++)
      for (let z = 0; z <= size; z++) {
        const made = has(built, x, z),
          town = has(s.settlements, x, z),
          rock = has(s.blocked, x, z);
        const next = built.some(
          ([a, b]) => Math.abs(x - a) + Math.abs(z - b) === 1,
        );
        draw(
          "block",
          x,
          z,
          0.035,
          0.93,
          0.1,
          0.93,
          made ? teal : rock ? ink : next ? 0x94cacf : 0x527583,
        );
        if (town) house(x, z, 0.83, made ? teal : gold);
        if (rock) draw("peak", x, z, 0.45, 0.77, 0.8, 0.77, ink);
        target(
          "cell" + x + "-" + z,
          x,
          z,
          0.13,
          () => action("build", x, z),
          town ? "★" : made ? "•" : "",
          0.72,
        );
      }
    status =
      tr("连接 ", "Linked ") +
      s.connected +
      "/3    " +
      tr("路段 ", "Supply ") +
      s.supply;
  }
  for (let i = count; i < pool.length; i++) pool[i].visible = false;
  if ($("status").textContent !== status) $("status").textContent = status;
  $("result").textContent =
    s.phase === "won"
      ? tr("首关完成", "Level complete")
      : s.phase === "lost"
        ? tr("再试一次", "Try again")
        : "";
  document.body.dataset.phase = s.phase;
  renderer.render(scene, camera);
}
let last = performance.now();
function frame(now) {
  level.step(Math.min(0.25, (now - last) / 1000));
  last = now;
  paint();
  requestAnimationFrame(frame);
}
paint();
requestAnimationFrame(frame);
