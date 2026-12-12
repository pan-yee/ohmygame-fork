const { app, BrowserWindow, session } = require("electron");
const { readFile, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const path = require("node:path");
const assert = require("node:assert/strict");
const dir = process.argv[2],
  dist = path.join(dir, "dist");
app.setPath("userData", dir);
app.on("window-all-closed", () => {});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const observeGame = require("./observe-game.cjs");

function point(x, y, width, height) {
  assert.ok(
    [x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1),
    "Expected normalized input coordinates",
  );
  return { x: Math.round(x * (width - 1)), y: Math.round(y * (height - 1)) };
}

async function input(c, item, phone, width, height) {
  const action = phone ? (item.phone ?? item) : item;
  const {
    gesture = "tap",
    durationMs = gesture === "hold" ? 650 : gesture === "drag" ? 280 : 50,
  } = action;
  assert.ok(
    Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= 2000,
    "Invalid input durationMs",
  );
  if (action.key) {
    assert.ok(
      !phone,
      "Phone cases require touch coordinates instead of keyboard keys",
    );
    c.sendInputEvent({ type: "keyDown", keyCode: action.key });
    await sleep(durationMs);
    c.sendInputEvent({ type: "keyUp", keyCode: action.key });
    return "key";
  }
  assert.ok(
    ["tap", "hold", "drag", "cancel"].includes(gesture),
    "Expected tap, hold, drag or cancel",
  );
  if (phone) {
    // Without a viewport meta tag, CSS coordinates can differ from screen pixels.
    [width, height] = await c.executeJavaScript(
      "[visualViewport.width, visualViewport.height]",
    );
  }
  const start = point(action.x, action.y, width, height);
  const end =
    gesture === "drag" ? point(action.toX, action.toY, width, height) : start;
  const send = async (type, pos) => {
    if (phone) {
      await c.debugger.sendCommand("Input.dispatchTouchEvent", {
        type: "touch" + type,
        touchPoints: pos ? [{ ...pos, id: 0, force: 1 }] : [],
      });
    } else {
      const mouse = { Start: "mouseDown", Move: "mouseMove", End: "mouseUp" };
      c.sendInputEvent({
        type: mouse[type],
        ...(pos ?? end),
        button: "left",
        clickCount: 1,
      });
    }
  };
  if (!phone) {
    assert.notEqual(
      gesture,
      "cancel",
      "Touch cancellation belongs in the phone override",
    );
    c.sendInputEvent({ type: "mouseMove", ...start });
  }
  await send("Start", start);
  if (gesture === "drag") {
    for (let i = 1; i <= 8; i++) {
      await sleep(durationMs / 8);
      await send("Move", {
        x: Math.round(start.x + ((end.x - start.x) * i) / 8),
        y: Math.round(start.y + ((end.y - start.y) * i) / 8),
      });
    }
  } else await sleep(durationMs);
  await send(gesture === "cancel" ? "Cancel" : "End");
  return gesture;
}

// Record a bounded, continuous 12 fps sequence from Electron paints. When nothing
// changes, repeat the last frame so the movie retains real timing.
async function recordClip(c) {
  await c
    .executeJavaScript("window.__routeObserver.startAudio()")
    .catch(() => {});
  let latest = await c.capturePage();
  let frame = 0,
    failed,
    previous,
    jpeg;
  const start = performance.now();
  const paint = (_event, _rect, image) => {
    latest = image;
  };
  c.on("paint", paint);
  let pending = Promise.resolve();
  const tick = () => {
    const target = Math.min(
      12 * 30,
      Math.floor(((performance.now() - start) * 12) / 1000) + 1,
    );
    if (target <= frame || failed) return;
    if (latest !== previous) {
      jpeg = latest
        .resize({ width: 960, height: 540, quality: "good" })
        .toJPEG(86);
      previous = latest;
    }
    const buffer = jpeg;
    while (frame < target) {
      const name = "frame-" + String(frame++).padStart(3, "0") + ".jpg";
      pending = pending
        .then(() => writeFile(path.join(dir, name), buffer))
        .catch((error) => {
          failed = error;
        });
    }
  };
  const timer = setInterval(tick, 1000 / 12);
  return async () => {
    clearInterval(timer);
    c.off("paint", paint);
    tick();
    const audio = await c
      .executeJavaScript("window.__routeObserver.stopAudio()")
      .catch(() => null);
    if (audio && audio.length < 2_000_000)
      await writeFile(
        path.join(dir, "gameplay.webm"),
        Buffer.from(audio, "base64"),
      );
    await pending;
    if (failed) throw failed;
    return {
      clipFrames: frame,
      clipFps: 12,
      gameAudio: !!audio && audio.length < 2_000_000,
    };
  };
}

async function capture(c, width, height, name) {
  const image = (await c.capturePage()).resize({ width, height });
  if (name) await writeFile(path.join(dir, name + ".png"), image.toPNG());
  const bitmap = image.resize({ width: 256, height: 144 }).toBitmap();
  let lo = 255,
    hi = 0;
  for (let i = 0; i < bitmap.length; i += 4) {
    const v = (bitmap[i] + bitmap[i + 1] + bitmap[i + 2]) / 3;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  assert.ok(hi - lo > 12, "Blank frame");
  return bitmap;
}

function changed(before, after, bounds = [0, 0, 1, 1]) {
  let diff = 0,
    count = 0;
  const [left, top, right, bottom] = bounds;
  for (let y = Math.floor(top * 144); y < bottom * 144; y++) {
    for (let x = Math.floor(left * 256); x < right * 256; x++) {
      const i = 4 * (y * 256 + x);
      count++;
      if (
        Math.abs(before[i] - after[i]) +
          Math.abs(before[i + 1] - after[i + 1]) +
          Math.abs(before[i + 2] - after[i + 2]) >=
        42
      )
        diff++;
    }
  }
  return diff / Math.max(1, count);
}

async function open(base, width, height, phone, record, errors) {
  const sandbox = session.fromPartition(
    "route-test-" + require("node:crypto").randomUUID(),
  );
  await sandbox.setProxy({ mode: "direct" });
  sandbox.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  sandbox.setPermissionCheckHandler(() => false);
  sandbox.webRequest.onBeforeRequest((details, done) => {
    const allowed =
      details.url.startsWith(base) || /^(data:|blob:)/.test(details.url);
    if (!allowed) errors.push("Non-local game dependency");
    done({ cancel: !allowed });
  });
  sandbox.webRequest.onCompleted((d) => {
    if (d.statusCode >= 400 && !d.url.endsWith("/favicon.ico"))
      errors.push(d.url);
  });
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    webPreferences: {
      session: sandbox,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  const c = win.webContents;
  c.setAudioMuted(true);
  c.setFrameRate(60);
  c.on("paint", () => {});
  c.setWindowOpenHandler(() => ({ action: "deny" }));
  c.on("console-message", (d) => {
    if (d.level === "error") errors.push(d.message);
  });
  c.on("did-fail-load", (_e, code, text, url) =>
    errors.push(code + ": " + text + " " + url),
  );
  await win.loadURL("about:blank");
  c.debugger.attach("1.3");
  await c.debugger.sendCommand("Page.enable");
  await c.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
    source: "(" + observeGame.toString() + ")(" + record + ");",
  });
  if (phone) {
    await c.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await c.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      screenWidth: width,
      screenHeight: height,
      deviceScaleFactor: 1,
      mobile: true,
      screenOrientation:
        width > height
          ? { type: "landscapePrimary", angle: 90 }
          : { type: "portraitPrimary", angle: 0 },
    });
  }
  const start = performance.now();
  await win.loadURL(base);
  for (let i = 0; i < 80; i++) {
    if (
      await c.executeJavaScript(
        "typeof window.__OHMYGAME_PLAYTEST__?.snapshot === 'function' || typeof window.__gameReview === 'function'",
      )
    ) {
      const readyMs = performance.now() - start;
      await sleep(250);
      return { win, c, readyMs };
    }
    await sleep(100);
  }
  throw Error("Game snapshot hook was not ready after loading");
}

async function run() {
  await app.whenReady();
  const server = createServer(async (req, res) => {
    try {
      const name =
        decodeURIComponent(new URL(req.url, "http://localhost").pathname).slice(
          1,
        ) || "index.html";
      const file = path.resolve(dist, name);
      if (!file.startsWith(dist + path.sep)) throw Error();
      const data = await readFile(file);
      const mime = {
        js: "text/javascript",
        mjs: "text/javascript",
        html: "text/html",
        css: "text/css",
        json: "application/json",
        wasm: "application/wasm",
        png: "image/png",
        svg: "image/svg+xml",
        webp: "image/webp",
        jpg: "image/jpeg",
        mp3: "audio/mpeg",
        ogg: "audio/ogg",
      };
      res.setHeader(
        "Content-Type",
        mime[path.extname(file).slice(1)] || "application/octet-stream",
      );
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const raw = JSON.parse(await readFile(path.join(dir, "cases.json"), "utf8"));
  const {
    cases,
    pipeline,
    orientation,
    profileMs = 2500,
  } = Array.isArray(raw) ? { cases: raw } : raw;
  assert.ok(
    Number.isFinite(profileMs) && profileMs >= 1800 && profileMs <= 60000,
    "Invalid profileMs (1800–60000)",
  );
  const views = [];
  for (const phone of [false, true]) {
    const [width, height] = phone
      ? orientation === "landscape"
        ? [844, 390]
        : [390, 844]
      : [1280, 720];
    let changes = 0,
      visibleChanges = 0,
      detailMotion = 0,
      detailScene,
      clip;
    const errors = [],
      gestures = [];
    const { win, c, readyMs } = await open(
      base,
      width,
      height,
      phone,
      !phone,
      errors,
    );
    const snapshot = () =>
      c
        .executeJavaScript(
          "JSON.stringify(window.__OHMYGAME_PLAYTEST__?.snapshot?.() ?? window.__gameReview())",
        )
        .then(JSON.parse);
    let last = await snapshot();
    let before = await capture(c, width, height, phone ? null : "overview");
    const stop = phone ? null : await recordClip(c);
    const start = performance.now();
    for (const item of cases) {
      assert.ok(
        performance.now() - start < 30000,
        "Playtest exceeds 30 s per replay",
      );
      gestures.push(await input(c, item, phone, width, height));
      const delay = item.waitMs ?? 400;
      assert.ok(
        Number.isFinite(delay) && delay >= 0 && delay <= 2000,
        "Invalid waitMs",
      );
      await sleep(Math.max(120, delay));
      const current = await snapshot();
      assert.ok(Object.keys(item.expect).length > 0, "Missing assertion");
      for (const [key, val] of Object.entries(item.expect)) {
        assert.deepEqual(
          current[key],
          val,
          "Expected " +
            key +
            "=" +
            JSON.stringify(val) +
            " at " +
            width +
            ", got " +
            JSON.stringify(current[key]),
        );
        if (JSON.stringify(last[key]) !== JSON.stringify(val)) changes++;
      }
      const detail = item.detail && !detailScene;
      const after = await capture(
        c,
        width,
        height,
        detail ? (phone ? "phone" : "closeup") : null,
      );
      if (changed(before, after) >= 0.0003) visibleChanges++;
      if (detail) {
        detailScene = await c.executeJavaScript(
          "window.__routeObserver.scene()",
        );
        detailMotion = changed(before, after, detailScene.bounds);
      }
      last = current;
      before = after;
    }
    if (stop) clip = await stop();
    // Freeze and resume the simulated phone tab. A responsive game must retain
    // its review hook and recover without an uncaught exception.
    if (phone) {
      await c.debugger.sendCommand("Page.setWebLifecycleState", {
        state: "frozen",
      });
      await sleep(100);
      await c.debugger.sendCommand("Page.setWebLifecycleState", {
        state: "active",
      });
      await snapshot();
    }
    win.destroy();
    assert.deepEqual(errors, []);
    assert.ok(changes >= 2, "Need at least two asserted changes");
    assert.ok(
      visibleChanges >= 2,
      "Need visible gameplay changes after at least two inputs",
    );
    assert.ok(detailScene, "Missing gameplay detail case");
    if (pipeline === "3d") {
      assert.ok(
        ["webgl", "webgl2", "experimental-webgl", "webgpu"].includes(
          detailScene.kind,
        ) && detailScene.draws > 0,
        "3D requires a visible WebGL/WebGPU scene and real graphics operations",
      );
      assert.ok(
        detailScene.canvasCoverage >= 0.4,
        "3D canvas coverage below 40% at " + width,
      );
      assert.ok(
        detailMotion >= 0.002,
        "Detail case needs a visible camera or scene change",
      );
    }

    // Use a cold replay up to the same detail action. Recording overhead and a
    // long profile then cannot perturb the timeline of subsequent assertions.
    const replay = await open(base, width, height, phone, false, errors);
    let profile;
    for (const item of cases) {
      await input(replay.c, item, phone, width, height);
      await sleep(Math.max(120, item.waitMs ?? 400));
      if (item.detail) {
        profile = await replay.c.executeJavaScript(
          "window.__routeObserver.profile(" + profileMs + ")",
        );
        break;
      }
    }
    replay.win.destroy();
    assert.deepEqual(errors, []);
    if (pipeline === "3d") {
      assert.ok(
        profile.frames >= 2 &&
          (profile.frames * 1000) / profile.durationMs >= 18,
        "3D frame budget failed: profile the active render loop, not a paused or static screen",
      );
    }
    views.push({
      width,
      height,
      readyMs,
      cases: cases.length,
      changes,
      visibleChanges,
      detailMotion,
      canvasCoverage: detailScene.canvasCoverage,
      inputKind: phone ? "touch" : "desktop",
      gestures,
      ...profile,
      ...clip,
    });
  }
  server.close();
  await writeFile(path.join(dir, "results.json"), JSON.stringify(views));
  assert.ok(
    views.every((v) => v.p95 > 0 && v.p95 <= 50),
    "Frame budget failed: " + JSON.stringify(views),
  );
}
run().then(
  () => app.exit(0),
  async (error) => {
    await writeFile(path.join(dir, "failure.txt"), String(error));
    console.error(error);
    app.exit(1);
  },
);
