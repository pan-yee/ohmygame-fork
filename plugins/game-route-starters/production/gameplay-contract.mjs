// Cases are checked here for meaningful outcomes. The offline runner then replays each input
// and compares every asserted field against the actual snapshot on both devices.
const count = n => Number.isSafeInteger(n) && n >= 0;
const positive = n => Number.isFinite(n) && n > 0;
const position = p => Number.isFinite(p.playerX) && Number.isFinite(p.playerZ);
const tile = v => Array.isArray(v) && v.length === 2 && v.every(count);
const pair = (rows, check) => rows.some((a, i) => rows.slice(i + 1).some(b => check(a, b)));

function requireState(ok, detail) {
  if (!ok) throw new Error("Gameplay assertion required: " + detail);
}

export function assertGameplay(genre, cases) {
  requireState(Array.isArray(cases), "ordered input cases");
  const states = cases.map(c => c?.expect ?? {});
  const end = states.findIndex(s => s.phase === "won");
  const start = states.slice(0, end).findLastIndex(s => s.phase === "lost") + 1;
  const playing = states.slice(start, end);
  const win = states[end];
  const retry = states.slice(end + 1).find(s => s.phase === "playing");
  requireState(end > 0 && playing.some(s => s.phase === "playing") && retry,
    "play, win and restart (phase playing, won, playing)");
  const run = [...playing, win];
  switch (genre) {
    case "towerDefense":
      requireState(pair(run, (a, b) => a.towerLevel === 1 && count(b.towerLevel) && b.towerLevel > 1 &&
        count(a.coins) && count(b.coins) && a.coins > b.coins), "tower upgrade and coins spent");
      requireState(positive(win.wave) && win.remaining === 0 && positive(win.baseHP) && positive(win.kills),
        "wave, remaining, baseHP and kills at victory");
      requireState(retry.towerLevel === 0 && retry.wave === 0, "empty towers and wave after restart");
      break;
    case "miniatureWorld":
      requireState(pair(run, (a, b) => position(a) && position(b) &&
        (a.playerX !== b.playerX || a.playerZ !== b.playerZ)), "playerX or playerZ movement");
      requireState(pair(run, (a, b) => Number.isFinite(a.yaw) && Number.isFinite(b.yaw) && a.yaw !== b.yaw),
        "camera yaw change");
      requireState(playing.some(s => count(s.collected) && count(win.collected) && s.collected < win.collected)
        && win.gateOpen === true && retry.collected === 0, "collect landmarks, open gate and restart");
      break;
    case "cardPuzzle":
      requireState(playing.some(s => count(s.first) && s.matched === 0 && count(s.turns) &&
        count(win.turns) && s.turns > win.turns && retry.turns === s.turns), "card reveal, turn spent and restored");
      requireState(count(win.matched) && win.matched > 0 && retry.first === null && retry.matched === 0,
        "matched pairs at victory and fresh deck after restart");
      break;
    case "actionRoguelike": {
      // A stable counter also works for short reactions captured after the animation ends.
      const stagger = playing.findIndex((s, i) => positive(s.enemyHP) && count(s.counterattacks) &&
        playing.slice(0, i).some(before => positive(before.enemyHP) && before.enemyHP > s.enemyHP &&
          (s.enemyMode === "stagger" || (count(before.staggers) && count(s.staggers) && s.staggers > before.staggers))));
      requireState(stagger >= 0 && run.slice(stagger + 1).some(s =>
        count(s.counterattacks) && s.counterattacks > playing[stagger].counterattacks),
        "enemyHP reduction, stagger and subsequent increase in counterattacks");
      requireState(pair(run, (a, b) => positive(a.damage) && positive(b.damage) && b.damage > a.damage),
        "increased damage after upgrade");
      requireState(win.enemyHP === 0 && positive(win.hp) && retry.hits === 0 && positive(retry.hp) &&
        retry.hp >= win.hp, "enemy defeat, surviving hp and reset hit count");
      break;
    }
    case "isometricStrategy":
      requireState(pair(playing, (a, b) => positive(a.zoom) && positive(b.zoom) && a.zoom !== b.zoom &&
        tile(a.selected) && tile(b.selected) && a.selected.every((v, i) => v === b.selected[i])),
        "same selected tile at two zoom values");
      requireState(pair(run, (a, b) => count(a.builtCount) && count(b.builtCount) && a.builtCount < b.builtCount &&
        count(a.supply) && count(b.supply) && a.supply > b.supply), "supply spent for a new building");
      requireState(positive(win.connected) && retry.builtCount === 0 && retry.connected === 0,
        "connected settlements and empty map on restart");
      break;
    default:
      throw new Error("Unsupported gameplay genre");
  }
}
