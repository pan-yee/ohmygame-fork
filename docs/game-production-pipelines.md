# Game production pipelines

New routes need no title. The first agent turn names the project from the idea.
Without an idea, the local prototype keeps its route or template title.
Advanced settings contain the seed, retry count and tower defense waves.

Choose the rendering model from the interaction and art direction. Keep
the existing engine for an established game. Build one representative
playable slice before producing the remaining assets or levels.

| Pipeline | Authoring and simulation | Acceptance checks |
| --- | --- | --- |
| 2D | Set a reference resolution, aspect policy, sprite pivots and render layers. Use integer scaling for pixel art where practical. Keep hitboxes, simulation timing and UI independent of sprite presentation. | Test desktop and narrow touch layouts, pointer-to-world mapping, layer order, input feedback and readable HUD. |
| 2.5D | Choose projected 2D or sprites in 3D. Define an authoritative ground plane, camera projection, inverse picking, footprint and elevation rules. Attach sprite pivots to feet and set explicit rules for depth ties and large occluders. | Test inverse picking at different zooms and viewport sizes, sprites crossing at equal depth, ramps and bridges, partially occluded targets and separate touch selection. |
| 3D | Establish world units, pivots and model footprints. Sign off one terrain, light and camera slice with production-intent assets. Budget complete model downloads, texture memory, animation and draw calls. Instance compatible repeated props. | Verify close-ups, camera near plane and collision during transitions, asset loads in packaged previews, and draw calls and frame-time percentiles on target hardware. |

Keep progression, encounters and economy in data. Separate the simulation
from rendering and use timed state assertions for deterministic regressions.
Apply the latest project engine and look-development requirements when
verifying a production game.

## Game Route

Open **New game → Game Route**, choose a genre, view and engine and press
**Start building**. An idea or attachment starts a conversation with the
selected model once the local prototype passes both playtests. The agent
receives the original idea and attachments, the target engine, the tested
game, and instructions to adapt it, verify its new build and stop for
human review. The imported project becomes the conversation's workspace.
The prototype checks cover the initial game only.

Three.js is the default. Leave the idea and attachments empty to open the
tested Three.js prototype without a model call. Other web targets such as
Phaser need an idea or attachment and a connected agent to port that reference. The requested target is
recorded in the run and in the production blueprint. The original WebGL and
Godot camp presets remain available under tower defense. Godot opens a native
plugin project with its own checks. The web approval gate only covers web
projects. No workflow automatically buys assets, approves a level or publishes.

Closing the dialog during generation keeps the local run. Reopen it from
**Run history**, review the draft and press **Continue building**. Viewing a
previous run never starts a model request. If the optional local runner is
unavailable, web projects can still start with the selected agent and the
normal route blueprint.

| Route | First-level goal |
| --- | --- |
| Tower defense | Build and upgrade towers to protect a beacon. |
| Miniature world | Collect three crystals and return to the portal. |
| Cards and puzzles | Match four pairs within the turn limit. |
| Action roguelike | Dodge, upgrade and defeat the elite. |
| Isometric strategy | Connect three towns before supplies run out. |

The source checkout bundles the route mechanics with Three.js. All five
use WebGL with a top-down orthographic (2D), isometric (2.5D) or perspective
(3D) camera. The seed changes the palette and route details. The factory
does not convert arbitrary prompts or existing projects. Tower defense also
offers the earlier 3D camp game under **WebGL** and **Godot 4**. A missing
`route` field identifies that original format in stored records.

Both workflows use a trusted Game Factory checkout. Its Python code runs locally
with your user permissions. Keep the checkout outside game workspaces.
The example below uses the CLI contract at revision `1f23f76`.

From that checkout on Windows, prepare a Python 3.11+ environment. Skip the
Playwright commands if you only need Godot.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-qa.txt
.\.venv\Scripts\python.exe -m playwright install chromium --only-shell
```

Set the following absolute paths in OhMyGame's ignored `.env.local` and
restart the daemon. Use forward slashes on Windows. On macOS the runner
uses `.venv/bin/python` in the same checkout.

| Setting | Value |
| --- | --- |
| `OHMYGAME_FACTORY_ROOT` | Trusted directory containing `pipeline.py`, `briefs/warring_states.json` and `.venv`. |
| `OHMYGAME_FACTORY_BROWSER` | Path to the installed Chromium headless shell for WebGL. Without this setting the Python runner probes installed browsers. |
| `GODOT_EXECUTABLE` | Godot 4 executable for headless checks, or put `godot` or `godot4` on PATH. |
| `GODOT_PATH` | Godot editor for the OhMyGame plugin. Enable the plugin to import a Godot project. Web preview also needs matching export templates. |

For the five Three.js games the daemon bundles the local starter with
esbuild. The route runner tests a fresh copy of the page in Chromium,
using pointer and emulated touch input and a controlled animation clock.
Both runs must win and restart. Local retries apply to that QA stage.
Rechecking or resuming rebuilds the same run from its recorded settings
and repeats the tests. The release includes the standalone HTML, game
specification, procedural asset metadata, checks and manifest. The studio imports the Web game as a managed route, binds its tested rules
to the blueprint and adds editable starter sources. A release still requires
the final build to pass verification and human approval.

For the original camp game choose WebGL or Godot, a name, wave count, seed and number of extra
local retries per eligible stage (0–3). Changes to balance can fail the
template's playtest. The daemon checks the plan before running. It fixes
both providers to builtin, uses local procedural models, requires runtime
QA, and permits zero AI calls, Tripo credits, paid retries or publishing.
These limits cover only this workflow. Missing dependencies block the
selected backend without switching engines.

One run can execute at a time. Close the dialog and return to **Run history**
to see progress through spec, tasks, assets, build, QA, package and report.
**Pause run** stops the current process. The camp CLI keeps completed checkpoints.
Use **Resume run** after an interruption or **Recheck** to validate a
completed run. The CLI checks inputs and output hashes before reusing
stages. It owns `runs/<id>/` under its checkout. OhMyGame keeps versioned
run records and the digest of the verified state under `game-factory/`
in its data directory. Keep both locations for future imports.

Import rechecks the output hashes, offline budget, GLB
geometry, quality reports, runtime checks and release manifest. It copies
only the tested project files, models and evidence to a new workspace.
WebGL includes a self-contained `index.html`. Godot delivers a source
project and keeps the raw GLBs for runtime loading. Start preview explicitly
as with other imported projects. The ZIP stays local. Automated checks
do not grant first-level approval or establish art quality or performance
on physical devices.

## Managed web routes in this fork

Use the Game Route card with the updated renderer and daemon in a source
checkout. The unified handoff posts the target engine and idea to
`/game-factory/:id/import`. The daemon derives genre and rendering from the
verified run and checks the requested engine. A legacy empty import body
still creates a standalone project. Direct creation without the local
runner passes the production object to `POST /projects`. Ordinary web games, imported
workspaces, blank projects and native editors keep their existing workflows.
The daemon reads the local game-route-starters plugin during creation.
Keep the source checkout and its Node dependencies available. Standalone
upstream and packaged desktop installations need separate integration.

Each managed project gets a one-level blueprint, proposed rules under data/,
starter/mechanics.mjs, design/production.md and a playtest plan to complete.
The blueprint contains local asset and verification commands. Static GLBs
use Blender 4.5. Rigged characters need a separate animation pipeline.
The agent adapts the proposed rules, prepares assets and builds dist/.
An agent turn with changes, test cases and a built index also triggers
a local verification pass when a valid current report is missing.

A managed verification checks the selected route, all declared level data,
the input plan and a temporary snapshot of dist/. The guide copied into
each project describes the [playtest contract](../plugins/game-route-starters/production/guide.md).
The bundled starter reuses SDK simulation code. Three-dimensional choices
with a 2D-first engine need an explicit 3D adapter. An edited choice remains
the user's choice.

- Supply 3–30 input cases including a detail action. Each genre requires
  specific state transitions, a win and a restart. For example, the action
  route checks that an enemy reacts to damage and subsequently counters.
  Visual observations use a status, note and evidence key. Keep blockers in
  the plan until resolved. Legacy text notes must be rechecked. Existing
  unversioned data is preserved, never silently converted to passing evidence.
- Run the local verifier with Node 22.19+. Each run uses isolated Electron
  sessions for desktop and touch (390×844 or 844×390). It captures a
  continuous 12 fps clip, optional game audio, frame intervals, heap samples
  and two viewpoints. A cold replay through the detail action isolates
  profiling from recording. Set profileMs to 30000–60000 for a stress run.
  The short default is a smoke test. Verify on target hardware separately.
- Defaults are 30 MiB for dist, 50 ms p95, and estimated inventory limits
  of 250,000 triangles, 300 draws and 128 MiB of texture memory. A 3D route
  needs actual graphics work, a moving scene and a visible rendering canvas.
  Inventory estimates cannot predict every frame. Visual and audio quality
  still require a human decision.
- The initial test and three changed repair attempts share review/status.json.
  Rechecking identical failures does not consume a repair. An interrupted
  run can be reclaimed after seven minutes. The current agent reads the
  failure and repairs the cause. The review dialog can request a targeted
  repair. No new model request is purchased by the verifier.
- Only an explicit 10/10 action approves the exact candidate. Keep first-level
  rules and original input cases intact when adding levels. Append consecutive
  IDs to levels, data/level-NN.json, and cases with level and expect.level.
  The first receipt and snapshot remain outside the workspace. Retest the
  full candidate and approve its new digest before publishing. If first-level
  content changes, review a new standalone baseline first.
- The daemon extracts the approved archive in an isolated directory. Only
  platform manifest updates and a cover can alter the scheduled output.
  File hashes are checked again on the final ZIP and its gameplay is replayed.
  Ordinary projects keep their own startup/build configuration.
- The next project on the same genre, rendering mode and engine receives the
  latest desktop/touch benchmark, category-specific regression suggestions
  and resolved candidate hashes. The local profile retains ten approved samples
  per combination without storing past prompts or game code in the benchmarks.

Run `node --test plugins/game-route-starters/production/asset-audit.test.mjs`,
`node scripts/test-production-play.mjs` and
`node --import tsx scripts/test-production-route.mjs` for offline regression
checks. They use disposable fixtures and never contact a publisher.

## Regression checks in OhMyGame

- Vitest covers the tower firing rate, hybrid phases, and canvas asset
  budget, including duplicate and external model references.
- After `bun run build:host` and `bun run build:renderer`, run
  `node scripts/test-web-game-runtime.mjs --gameplay-only`. It checks 2D
  keyboard event handling and a 3D WebGL hybrid fixture with browser click
  input, a fixed obstacle, instancing, and frame-content assertions. Set
  `OHMYGAME_GAMEPLAY_REPORT` to a directory to save follow and tactical
  screenshots plus metrics JSON. The platform build workflow archives them.
- The fixture reports draw calls, triangles and p95 frame interval for
  troubleshooting. It uses a compact viewport and test geometry, so record
  separate target-device and production-art measurements for release.
  A 2.5D game also needs its own picking and occlusion fixtures.

## Blender hero asset reference

The editable waystone is generated from `test/fixtures/diorama-hero.json`.
The generator preserves the separate source parts and bevel modifiers and
bakes Cycles AO on the export geometry. The installed Blender plugin exports
the GLB; the gate checks bounds, triangle and byte budgets, PBR settings,
and grayscale range in every primitive's `COLOR_0`. The GLB keeps the base
tint as a material factor so the runtime can toggle AO for comparison.
The editable bake retains its full range; the exported strength is recorded
in the report to make close-up art review reproducible.

Set `BLENDER_EXECUTABLE` to the Blender 4.5 binary. Prepare preinstalled
plugins and build the host and renderer, then run:

```sh
node scripts/check-diorama-hero.mjs --preview
```

The default output directory is `.runtime/diorama-hero`. It holds the
editable source, verified GLB, asset report, paired AO close-ups and a
pixel-difference report. Without `--preview`, the command runs the
Blender-to-GLB gate alone. The default CI gameplay fixture requires no
Blender installation; run the asset gate on a machine equipped with it.

## Production scene approval

Use one playable scene and one set of approved reference views before
scaling asset or level production. Review in this order:

1. Lock art direction, composition, scale and target hardware. Record
   reference views and readability goals in the asset briefs.
2. Approve graybox silhouettes, gameplay distances, player scale, camera
   behavior and encounter readability in the game.
3. Create and review production geometry, UVs and texel density, baked maps,
   PBR materials, LODs and collision. For animated actors, add deformation,
   locomotion and action checks.
4. Dress the scene and tune terrain transitions, lighting, VFX and grade
   from both gameplay and close-up views. Compare captures after each pass.
5. Check packaged builds, target-device frame-time and memory budgets, and
   asset loading and teardown. Keep the approved captures and measurements.

The sample automates a geometry, AO, export and renderer round trip. A
production art review still needs to approve the actual scene and assets.

### First-level approval gate

For production 2D, 2.5D and 3D games, finish and review the first playable level before
creating later levels, variants or bulk asset batches. Open defects stay in
the review; a new material change to the approved baseline needs another
review. Automated checks prepare the evidence. Only the person reviewing
the level can approve expansion.

Save `design/first-level-review.json` in the game workspace. Point
`buildArtifact` to the actual packaged game shared for approval. Use a ZIP
for a build with multiple files, or the game file itself if self-contained.
Reviews created before the artifact field was added need a new review and
approval. Use the revision of the packaged build or an immutable build ID:

```json
{
  "schemaVersion": 1,
  "sliceId": "level-01",
  "pipeline": "3d",
  "buildId": "replace-with-build-id",
  "buildArtifact": "review/first-level.zip",
  "target": { "engine": "example-engine", "renderer": "example-renderer", "device": "example-device" },
  "checks": {
    "artDirection": "pending", "graybox": "pending", "assets": "pending",
    "lookDevelopment": "pending", "gameplay": "pending", "performance": "pending",
    "packagedBuild": "pending"
  },
  "blockers": [],
  "evidence": {
    "overview": "review/overview.png", "closeup": "review/closeup.png",
    "gameplay": "review/gameplay.mp4", "assetReport": "review/assets.json",
    "performanceReport": "review/performance.json", "playtestReport": "review/playtest.md"
  }
}
```

Set `pipeline` to `2d`, `2.5d` or `3d`. Add the matching check and
evidence keys to the example:

| Pipeline | Additional check keys | Additional evidence keys |
| --- | --- | --- |
| `2d` | `spriteReadability`, `inputAndScaling`, `audioAndFeedback` | `viewportComparison` |
| `2.5d` | `projectionAndPicking`, `depthAndOcclusion`, `elevationAndCollision`, `audioAndFeedback` | `viewportComparison`, `spatialReport` |
| `3d` | Use the common checks and the 3D acceptance criteria above. | Use the common evidence. |

Use the viewport comparison to show the gameplay HUD, controls and visible
area on the intended input and aspect-ratio targets. In the 2.5D spatial
report, include the cases for depth ties, occluded targets, and elevation
and collision applicable to the scene.

Change each check to `passed` only after exercising it on the indicated
build and device. For a web game, send actual player input with `game_use`
`act` and add `assertions` for runtime health and expected bridge state.
For example, after an attack use
`{"noRuntimeErrors":true,"state":[{"path":["boss","hp"],"equals":90}]}`
if the test starts from a known state and expects the boss to have 90 HP
after the attack. A failing assertion returns the mismatch to the agent.
Record the result and use separate screenshots for visual review.

Call the read-only `check_first_level` tool to get the build hash and a
digest binding the review to the artifact and its evidence. The equivalent CLI from a source checkout is
`node scripts/check-first-level.mjs <game-workspace>`.
Share that build and evidence, then pause.

After explicit human approval and a 10/10 score for the reviewed build, preserve that response
and save a receipt at `design/first-level-approval.json` with
`decision: "approved"`, numeric `score: 10`, `sliceId`, `buildId`, `reviewSha256`, `reviewer`
and `approvedAt` (ISO timestamp). The checker never writes approvals.
Call `check_first_level` with `expansionBuildId` (or run
`node scripts/check-first-level.mjs <game-workspace> --expand <build-id>`)
before starting the next level. If the playable baseline changed, rebuild
the artifact and obtain sign-off on that build. Missing evidence, a stale receipt or a
different build fails the check. Below 10/10, refine the same first level and
present a new build. The receipt records the human decision;
the script cannot authenticate a reviewer or prevent unrelated editors
from changing workspace files.
