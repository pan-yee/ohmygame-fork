// Installed before page scripts. Observe the game's actual contexts without requesting
// new ones, which would lock an uninitialized canvas to the wrong renderer.
module.exports = function observeGame(record) {
  const contexts = new WeakMap();
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const result = getContext.apply(this, args);
    if (result && !contexts.has(this)) {
      const stats = { kind: args[0], draws: 0 };
      contexts.set(this, stats);
      for (const key of [
        "drawArrays",
        "drawElements",
        "drawArraysInstanced",
        "drawElementsInstanced",
        "getCurrentTexture",
      ]) {
        const draw = result[key];
        if (!draw) continue;
        result[key] = function (...params) {
          const value = draw.apply(this, params);
          stats.draws++;
          return value;
        };
      }
    }
    return result;
  };
  function scene() {
    let best = { canvasCoverage: 0, kind: null, draws: 0 };
    for (const canvas of document.querySelectorAll("canvas")) {
      if (
        !canvas.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      )
        continue;
      const r = canvas.getBoundingClientRect();
      const left = Math.max(0, r.left),
        top = Math.max(0, r.top);
      const right = Math.min(innerWidth, r.right),
        bottom = Math.min(innerHeight, r.bottom);
      const coverage =
        (Math.max(0, right - left) * Math.max(0, bottom - top)) /
        (innerWidth * innerHeight);
      if (coverage <= best.canvasCoverage) continue;
      best = {
        canvasCoverage: coverage,
        ...contexts.get(canvas),
        bounds: [
          left / innerWidth,
          top / innerHeight,
          right / innerWidth,
          bottom / innerHeight,
        ],
        width: canvas.width,
        height: canvas.height,
      };
    }
    return best;
  }
  const percentile = (arr, p) =>
    arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
  async function profile(ms) {
    const start = scene();
    const mainCanvas = Array.from(document.querySelectorAll("canvas")).find(
      (el) =>
        contexts.get(el)?.kind === start.kind &&
        el.width === start.width &&
        el.height === start.height,
    );
    const stats = contexts.get(mainCanvas);
    const samples = [],
      rendered = [],
      draws = [];
    let last = stats?.draws;
    const heap = () => performance.memory?.usedJSHeapSize ?? null;
    const heapStart = heap();
    await new Promise((resolve) => {
      requestAnimationFrame(function tick(time) {
        samples.push(time);
        if (stats && stats.draws !== last) {
          rendered.push(time);
          draws.push(stats.draws - last);
          last = stats.draws;
        }
        if (time - samples[0] >= ms) resolve();
        else requestAnimationFrame(tick);
      });
    });
    const durationMs = samples.at(-1) - samples[0];
    const intervals = (ticks) =>
      ticks
        .slice(1)
        .map((t, i) => t - ticks[i])
        .sort((a, b) => a - b);
    const browser = intervals(samples);
    // Include startup and tail gaps so paused or stopped loops do not score as fast.
    const frames = intervals([samples[0], ...rendered, samples.at(-1)]);
    const active = rendered.length > 1 ? frames : browser;
    return {
      durationMs,
      heapStart,
      heapEnd: heap(),
      frameSource: active === frames ? "graphics" : "browser",
      browserP95: percentile(browser, 0.95),
      p95: percentile(active, 0.95),
      p99: percentile(active, 0.99),
      longestFrameMs: active.at(-1),
      frames: rendered.length,
      maxDrawsPerFrame: Math.max(0, ...draws),
      scene: scene(),
    };
  }
  // Only the current game's Web Audio output and media elements feed the copy.
  // There is no access to system audio, the microphone or other tabs.
  let mix, bus, recorder, chunks;
  const tracks = new Set();
  function addTrack(track) {
    if (tracks.has(track)) return;
    tracks.add(track);
    if (mix) mix.createMediaStreamSource(new MediaStream([track])).connect(bus);
  }
  if (record && window.MediaRecorder && window.AudioContext) {
    const copies = new WeakMap();
    const connect = AudioNode.prototype.connect,
      disconnect = AudioNode.prototype.disconnect;
    AudioNode.prototype.connect = function (...args) {
      const value = connect.apply(this, args);
      const [target, output = 0] = args;
      if (
        target === this.context.destination &&
        this.context.createMediaStreamDestination
      ) {
        try {
          if (!copies.has(target)) {
            const copy = this.context.createMediaStreamDestination();
            copies.set(target, copy);
            addTrack(copy.stream.getAudioTracks()[0]);
          }
          connect.call(this, copies.get(target), output);
        } catch {
          /* Audio evidence is optional for unsupported codecs or contexts. */
        }
      }
      return value;
    };
    AudioNode.prototype.disconnect = function (...args) {
      const value = disconnect.apply(this, args);
      if (copies.has(args[0])) {
        try {
          disconnect.call(this, copies.get(args[0]), ...args.slice(1));
        } catch {
          /* already ended */
        }
      }
      return value;
    };
    document.addEventListener(
      "playing",
      ({ target }) => {
        if (
          !(target instanceof HTMLMediaElement) ||
          target.muted ||
          !target.volume
        )
          return;
        try {
          target.captureStream().getAudioTracks().forEach(addTrack);
        } catch {
          /* unsupported stream */
        }
      },
      true,
    );
  }
  function startAudio() {
    if (!record || !window.MediaRecorder || !window.AudioContext) return;
    mix = new AudioContext();
    bus = mix.createMediaStreamDestination();
    for (const track of tracks)
      mix.createMediaStreamSource(new MediaStream([track])).connect(bus);
    for (const name of ["pointerdown", "keydown"]) {
      document.addEventListener(
        name,
        () => {
          void mix.resume();
        },
        { once: true, capture: true },
      );
    }
    chunks = [];
    recorder = new MediaRecorder(bus.stream, {
      mimeType: "audio/webm",
      audioBitsPerSecond: 96000,
    });
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.start();
  }
  async function stopAudio() {
    if (!recorder) return null;
    const done = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.stop();
    await done;
    const available = tracks.size > 0 && mix.currentTime > 0;
    await mix.close();
    if (!available) return null;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(new Blob(chunks));
    });
  }
  Object.defineProperty(window, "__routeObserver", {
    value: Object.freeze({ scene, profile, startAudio, stopAudio }),
  });
};
