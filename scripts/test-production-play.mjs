// Run from the checkout with node scripts/test-production-play.mjs.
// Exercises the offline runner itself, independently of the plan and asset validators.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import electron from "electron";
import ffmpeg from "ffmpeg-static";

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const runner = path.resolve("plugins/game-route-starters/production/play.cjs");
const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>body,canvas,button { margin:0; width:100vw; height:100vh; overflow:hidden; touch-action:none; }
  button { font-size:80px; background:#112244; color:white; }</style>`;
const dom =
  html +
  `<button id="card">0</button><script>
  let n = Number(localStorage.getItem("turn") ?? 0);
  let moved = false, began = 0;
  const card = document.querySelector("button");
  const audio = new AudioContext();
  window.__gameReview = () => ({n});
  card.onpointerdown = () => { began = performance.now(); moved = false; };
  card.onpointermove = e => { if (e.pointerType === "touch") moved = true; };
  card.onpointerup = card.onpointercancel = e => {
    if (matchMedia("(pointer: coarse)").matches || innerWidth < 500) {
      if (e.pointerType !== "touch" || !e.isTrusted) throw Error("Expected native touch input");
      if (!n && !moved) throw Error("Missing drag");
      if (n === 1 && performance.now() - began < 450) throw Error("Missing long press");
      if (n === 2 && e.type !== "pointercancel") throw Error("Missing touch cancellation");
    }
    card.textContent = ++n;
    localStorage.setItem("turn", n);
    const oscillator = audio.createOscillator();
    oscillator.connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.1);
  };
</script>`;
const webgl =
  html +
  `<canvas width="900" height="600"></canvas><script>
  const canvas = document.querySelector("canvas");
  const gl = canvas.getContext("webgl2");
  const p = gl.createProgram();
  const add = (type, text) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(p, shader);
  };
  add(gl.VERTEX_SHADER, "attribute vec3 pos; uniform float yaw; varying vec3 color;" +
    "void main(){ float c=cos(yaw),s=sin(yaw); color=abs(pos); " +
    "gl_Position=vec4(c*pos.x+s*pos.z,pos.y,c*pos.z-s*pos.x,1.2); }");
  add(gl.FRAGMENT_SHADER, "precision mediump float; varying vec3 color; void main(){gl_FragColor=vec4(color,1.);}");
  gl.linkProgram(p);
  gl.useProgram(p);
  gl.enable(gl.DEPTH_TEST);
  const a=[-.9,-.7,-.3],b=[.9,-.7,-.3],d=[0,-.7,.9],apex=[0,.9,0];
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([a,b,apex,b,d,apex,d,a,apex,a,b,d].flat()),gl.STATIC_DRAW);
  const attr=gl.getAttribLocation(p,"pos");
  gl.enableVertexAttribArray(attr);
  gl.vertexAttribPointer(attr,3,gl.FLOAT,false,0,0);
  const yaw=gl.getUniformLocation(p,"yaw");
  let n=0;
  canvas.onpointerdown = e => {
    if (innerWidth < 1000 && e.pointerType !== "touch") throw Error("Expected phone tap");
    n++;
  };
  window.__gameReview=()=>({n});
  function frame() {
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(yaw,n*.7);
    gl.drawArrays(gl.TRIANGLES,0,12);
    requestAnimationFrame(frame);
  }
  frame();
</script>`;
const cases = [1, 2, 3].map((n) => ({
  x: 0.4,
  y: 0.4,
  detail: n === 2,
  expect: { n },
  waitMs: 180,
}));
const touch = cases.map((item, i) => ({
  ...item,
  phone: {
    x: 0.5,
    y: 0.5,
    toX: 0.4,
    toY: 0.6,
    gesture: ["drag", "hold", "cancel"][i],
  },
}));

async function run(page, options, expectedFailure) {
  const root = await mkdtemp(path.join(tmpdir(), "route-play-test-"));
  try {
    await mkdir(path.join(root, "dist"));
    await writeFile(path.join(root, "dist/index.html"), page);
    await writeFile(
      path.join(root, "cases.json"),
      JSON.stringify({ cases, profileMs: 1800, ...options }),
    );
    try {
      execFileSync(electron, [runner, root], {
        env,
        windowsHide: true,
        timeout: 45000 + 2 * (options.profileMs ?? 0),
        stdio: "pipe",
      });
    } catch (error) {
      const message = await readFile(
        path.join(root, "failure.txt"),
        "utf8",
      ).catch(() => null);
      if (!expectedFailure || !message) throw error;
      assert.match(message, expectedFailure);
      return;
    }
    assert.equal(
      expectedFailure,
      undefined,
      "Invalid 3D fixture reached approval",
    );
    const views = JSON.parse(
      await readFile(path.join(root, "results.json"), "utf8"),
    );
    assert.equal(views.length, 2);
    assert.equal(views[1].inputKind, "touch");
    assert.ok(
      views.every(
        (v) => v.changes === 3 && v.visibleChanges >= 2 && v.p99 >= v.p95,
      ),
    );
    assert.ok(views[0].clipFrames >= 6);
    for (const file of [
      "overview.png",
      "closeup.png",
      "phone.png",
      "frame-000.jpg",
    ])
      assert.ok((await stat(path.join(root, file))).size > 0);
    if (options.pipeline === "3d") {
      if (options.profileMs) {
        assert.ok(views.every((v) => v.durationMs >= options.profileMs));
        console.log(
          JSON.stringify(
            views.map(
              ({
                width,
                height,
                durationMs,
                frames,
                p95,
                p99,
                heapStart,
                heapEnd,
              }) => ({
                width,
                height,
                durationMs,
                frames,
                p95,
                p99,
                heapStart,
                heapEnd,
              }),
            ),
          ),
        );
      }
      assert.equal(views[1].width, 844);
      assert.ok(
        views.every(
          (v) =>
            v.frameSource === "graphics" &&
            v.scene.kind === "webgl2" &&
            v.frames > 20,
        ),
      );
    } else {
      assert.deepEqual(views[1].gestures, ["drag", "hold", "cancel"]);
      assert.equal(views[0].gameAudio, true);
      const audio = execFileSync(
        ffmpeg,
        [
          "-loglevel",
          "error",
          "-i",
          path.join(root, "gameplay.webm"),
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "s16le",
          "-",
        ],
        { windowsHide: true, timeout: 10000 },
      );
      assert.ok(
        audio.some((b, i) => i % 2 === 1 && b > 10 && b < 246),
        "No game audio samples captured",
      );
    }
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 150,
    });
  }
}
await run(dom, { pipeline: "2d", cases: touch });
await run(dom, { pipeline: "3d" }, /visible WebGL\/WebGPU scene/);
await run(webgl, {
  pipeline: "3d",
  orientation: "landscape",
  ...(process.argv.includes("--stress") ? { profileMs: 30000 } : {}),
});
console.log(
  "Offline WebGL, touch gestures, session isolation, desktop clip, game audio and false 3D rejection passed.",
);
