"""Build the five local route starters. Only the studio supplies inputs."""
import hashlib
import io
import json
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
import zipfile

from playwright.sync_api import sync_playwright


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def event(name, stage, **extra):
    print(json.dumps(dict(event=name, stage=stage, **extra)), file=sys.stderr, flush=True)


def play(browser, url, genre, touch):
    device = "touch" if touch else "desktop"
    page = browser.new_page(viewport=dict(width=390, height=844) if touch else dict(width=920, height=680),
                            has_touch=touch, is_mobile=touch)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(7000)
    # Drive the real animation loop with deterministic timestamps. No state edits.
    page.add_init_script("""
      window.onFactoryRules=r=>window.rules=r;
      let queue=[], t=performance.now();
      window.requestAnimationFrame=f=>queue.push(f);
      window.tick=n=>{while(n--){t+=250;queue.splice(0).forEach(f=>f(t))}};
    """)
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith("file:") else route.abort())
    try:
        page.goto(url)
        def tick(n=1):
            page.evaluate("n=>window.tick(n)", n)
        tick()
        initial = page.locator("#status").inner_text()
        rules = page.evaluate("window.rules")
        inputs = []
        def press(key):
            item = page.locator("#" + key)
            if not item.is_enabled():
                raise ValueError(f"{key} disabled: {page.locator('#status').inner_text()}")
            rect = item.bounding_box()
            point = (rect["x"] + rect["width"]/2, rect["y"] + rect["height"]/2)
            (page.touchscreen.tap if touch else page.mouse.click)(*point)
            inputs.append(key)
            tick()
        if genre == "towerDefense":
            for i in (0, 0, 1):
                press(f"slot{i}")
            for i in range(len(rules["waves"])):
                if i == 1:
                    press("slot2")
                if i == 2:
                    press("slot1")
                if i == 3:
                    press("slot3")
                if 4 <= i <= 6:
                    press("slot" + str(i - 4))
                press("wave")
                for _ in range(8):
                    tick(8)
                    if page.locator("#wave").is_enabled() or page.locator("body").get_attribute("data-phase") != "playing":
                        break
        elif genre == "miniatureWorld":
            for i in range(4):
                press(f"spot{i}")
        elif genre == "cardPuzzle":
            for i in sorted(range(8), key=rules["deck"].__getitem__):
                press(f"card{i}")
        elif genre == "isometricStrategy":
            for x, z in [(1,0),(2,0),(2,1),(3,1),(3,2),(4,2),(4,3),(4,4),(5,4),(5,5),(5,6),(6,6)]:
                press(f"cell{x}-{z}")
        elif genre == "actionRoguelike":
            press("upgrade")
            press("dodge")
            tick(47)
            for _ in range(7):
                press("attack")
        else:
            raise ValueError("Unknown genre")
        if page.locator("body").get_attribute("data-phase") != "won":
            raise ValueError(f"{device} did not win: {page.locator('#status').inner_text()} {errors[:1]}")
        press("restart")
        if (page.locator("body").get_attribute("data-phase") != "playing"
                or page.locator("#status").inner_text() != initial or errors):
            raise ValueError(f"{device} restart failed {errors[:1]}")
        return dict(device=device, won=True, restarted=True, passed=True, inputs=inputs, rules=rules)
    finally:
        page.close()


def main():
    inputs = Path(sys.argv[1])
    brief = json.loads((inputs / "brief.json").read_bytes())
    browser_path = brief.pop("browser", None)
    route = brief["route"]
    genre = route["genre"]
    templates = Path(__file__).resolve().parents[1] / "plugins/game-route-starters/production"
    recipes = json.loads((templates / "recipes.json").read_bytes())
    js = (inputs / "game.js").read_text(encoding="utf8")
    shell = (templates / "factory-game.html").read_text(encoding="utf8")
    html = shell.replace("LANGUAGE", route["locale"]).replace("GAME_CODE", js.replace("</script", r"<\/script")).replace(
        "BRIEF_JSON", encode(brief).decode().replace("<", r"\u003c"), 1).encode()
    fingerprint = digest(html + Path(__file__).read_bytes())
    root = Path.cwd().resolve()
    folder = root / "runs" / brief["id"]
    if folder.resolve() != folder:
        raise ValueError("Unexpected run directory")
    folder.mkdir(parents=True, exist_ok=True)
    state = dict(schema_version=1, engine="webgl", brief_id=brief["id"], input_fingerprint=fingerprint,
                 stages={}, status="running")

    def save(name, data):
        dest = folder / name
        if dest.resolve() != dest:
            raise ValueError("Unexpected output path")
        dest.parent.mkdir(exist_ok=True, parents=True)
        with NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
            tmp.write(data)
        Path(tmp.name).replace(dest)

    def stage(name, outputs):
        entries = []
        for file, data in outputs.items():
            save(file, data)
            entries.append(dict(path=file, bytes=len(data), sha256=digest(data)))
        state["stages"][name] = dict(status="succeeded", outputs=entries)
        save("state.json", encode(state))
        event("stage_succeeded", name)

    event("stage_started", "spec")
    spec = encode({**brief, "objective": recipes[genre]["objective"], "engine": "Three.js"})
    stage("spec", {"spec/game_spec.json": spec})
    budget = dict(schema_version=1, llm_enabled=False, asset_provider="procedural",
                  tripo_approved_credits=0, paid_retries=0)
    stage("tasks", {"tasks/budget.json": encode(budget), "tasks/checks.json": encode(recipes[genre]["checks"])})
    assets = encode(dict(provider="three-primitives", credits_consumed=0, seed=brief["seed"], genre=genre))
    stage("assets", {"assets/manifest.json": assets})
    stage("build", {"dist/index.html": html})
    event("stage_started", "qa")
    # Test the exact bytes in a private temporary folder. Never execute a prior run.
    page = inputs / "index.html"
    page.write_bytes(html)
    for attempt in range(brief["retries"]+1):
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(executable_path=browser_path, headless=True,
                                                     args=["--enable-unsafe-swiftshader"])
                checks = [play(browser, page.as_uri(), genre, touch) for touch in (False, True)]
                browser.close()
            break
        except Exception as exc:
            if attempt == brief["retries"]:
                event("stage_failed", "qa", error=str(exc))
                raise
    rules = checks[0].pop("rules")
    if rules != checks[1].pop("rules"):
        raise ValueError("The two playtests used different level rules.")
    report = encode(dict(engine="webgl", passed=True, validated_sha256=digest(html), checks=checks, rules=rules))
    stage("qa", {"qa/report.json": report})
    files = {"index.html":html, "asset_manifest.json":assets, "game_spec.json":spec, "qa_report.json":report}
    release = encode(dict(schema_version=1, project_id=brief["id"], engine="webgl", entry="index.html",
                          files=[dict(path=k, bytes=len(v), sha256=digest(v)) for k,v in files.items()]))
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
        for name, content in {**files, "release_manifest.json":release}.items():
            package.writestr(name, content)
    stage("package", {"dist/game.zip":archive.getvalue(), "dist/release_manifest.json":release})
    state["status"] = "succeeded"
    summary = dict(schema_version=1, project_id=brief["id"], engine="webgl", code_provider="builtin",
                   qa_passed=True, published=False, tripo_calls=0, tripo_credits_consumed=0,
                   package_sha256=digest(archive.getvalue()))
    stage("report", {"report/summary.json":encode(summary)})
    print(json.dumps(dict(id=brief["id"], fingerprint=fingerprint)))


if __name__ == "__main__":
    main()
