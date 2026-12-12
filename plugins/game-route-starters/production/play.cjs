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
async function run() {
  await app.whenReady();
  const server = createServer(async (req, res) => {
    try {
      const name = decodeURIComponent(new URL(req.url, "http://localhost").pathname).slice(1) || "index.html";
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
      res.setHeader("Content-Type", mime[path.extname(file).slice(1)] || "application/octet-stream");
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const errors = [],
    views = [];
  const sandbox = session.fromPartition("route-test");
  await sandbox.setProxy({ mode: "direct" });
  sandbox.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  sandbox.webRequest.onBeforeRequest((details, done) => {
    const allowed = details.url.startsWith(base) || /^(data:|blob:)/.test(details.url);
    if (!allowed) errors.push("Non-local game dependency");
    done({ cancel: !allowed });
  });
  sandbox.webRequest.onCompleted((d) => {
    if (d.statusCode >= 400 && !d.url.endsWith("/favicon.ico")) errors.push(d.url);
  });
  const cases = JSON.parse(await readFile(path.join(dir, "cases.json")));
  let frame = 0;
  for (const [width, height] of [
    [1280, 720],
    [390, 844],
  ]) {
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
    c.setFrameRate(60);
    c.on("paint", () => {});
    c.setWindowOpenHandler(() => ({ action: "deny" }));
    c.on("console-message", (d) => {
      if (d.level === "error") errors.push(d.message);
    });
    c.on("did-fail-load", (_e, code, text, url) => console.error(code, text, url, errors));
    await win.loadURL(base);
    await sleep(800);
    const snapshot = () =>
      c
        .executeJavaScript(
          "JSON.stringify(window.__OHMYGAME_PLAYTEST__?.snapshot?.() ?? window.__gameReview())",
        )
        .then(JSON.parse);
    let last = await snapshot(),
      changes = 0;
    const capture = async (name) => {
      const image = (await c.capturePage()).resize({ width, height });
      const bitmap = image.toBitmap();
      let lo = 255,
        hi = 0;
      for (let i = 0; i < bitmap.length; i += 68) {
        const v = (bitmap[i] + bitmap[i + 1] + bitmap[i + 2]) / 3;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      assert.ok(hi - lo > 12, "Blank frame");
      if (name) await writeFile(path.join(dir, name + ".png"), image.toPNG());
      if (width === 1280)
        await writeFile(path.join(dir, "frame-" + String(frame++).padStart(3, "0") + ".png"), image.toPNG());
    };
    await capture(width === 1280 ? "overview" : null);
    let times;
    for (const item of cases) {
      const input = (width === 390 && item.phone) || item;
      if (input.key) {
        for (const type of ["keyDown", "keyUp"]) c.sendInputEvent({ type, keyCode: input.key });
      } else {
        assert.ok(
          [input.x, input.y].every((v) => v >= 0 && v <= 1),
          "Expected normalized click",
        );
        const pos = {
          x: Math.round(input.x * (width - 1)),
          y: Math.round(input.y * (height - 1)),
          button: "left",
          clickCount: 1,
        };
        for (const type of ["mouseMove", "mouseDown", "mouseUp"]) c.sendInputEvent({ type, ...pos });
      }
      await sleep(120);
      await capture();
      await sleep(Math.max(0, Math.min(2000, item.waitMs ?? 400) - 120));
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
      last = current;
      // Sample active gameplay without screenshot encoding stalls or pausing the simulation.
      if (item.detail && !times) {
        times = await c.executeJavaScript(`new Promise(resolve => {
          const samples = [];
          requestAnimationFrame(function tick(t) {
            samples.push(t);
            if (t - samples[0] >= 1800) resolve(samples);
            else requestAnimationFrame(tick);
          });
        })`);
      }
      await capture(item.detail ? (width === 1280 ? "closeup" : "phone") : null);
    }
    assert.ok(changes >= 2, "Need at least two asserted changes");
    assert.ok(times, "Missing gameplay sample");
    const frameTimes = times
      .slice(1)
      .map((t, i) => t - times[i])
      .sort((a, b) => a - b);
    const p95 = frameTimes[Math.floor(frameTimes.length * 0.95)];
    assert.ok(p95 > 0, "No frame samples");
    assert.deepEqual(errors, []);
    const canvasCoverage =
      await c.executeJavaScript(`Math.max(0,...Array.from(document.querySelectorAll("canvas"),canvas=>{
      const r=canvas.getBoundingClientRect();
      return Math.max(0,Math.min(innerWidth,r.right)-Math.max(0,r.left)) *
        Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top)) / (innerWidth*innerHeight);
    }))`);
    views.push({ width, height, p95, cases: cases.length, changes, canvasCoverage });
    win.destroy();
  }
  server.close();
  await writeFile(path.join(dir, "results.json"), JSON.stringify(views));
  assert.ok(
    views.every((v) => v.p95 <= 50),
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
