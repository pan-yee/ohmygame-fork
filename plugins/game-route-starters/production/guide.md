# Production route

## First playable scene

Read `design/level-blueprint.json`, `data/level-01.json` and `starter/mechanics.mjs`. Use the requested idea and engine. Adapt the starter rules and objective before locking the first slice. Keep content data outside the code. Define the player goal, controls, camera, units, difficulty, win and loss rules, feedback timing, restart and save behavior. The starter already bundles the SDK modules it needs. A 3D route marked `requires-3d-adapter` must render a genuine WebGL or WebGPU scene with the user's chosen stack.

Start with one style reference, one scene, terrain, light and camera, and one to three focal assets. Compare an actual play view and a close-up. Check the readable shapes, contact shadows, contrast, animation timing, hit and recovery, reactions, sound and unobstructed HUD. Use only original or licensed resources, local tools and available subscription workflows. Do not purchase provider calls or use paid APIs.

## Assets and budgets

Place transparent sprite PNG layers in `art-src/sprites` and static GLBs in `art-src/static`. Use the blueprint processAssets command before building. Only use --chroma-green on intentional green screens. For projected sprites use --iso --pixels-per-metre 192 or a common density that accommodates the largest prop. Use each frame's recorded pivot and bounds, including the projected floor origin. Verify equal-depth ordering, inverse picking and elevations at two zoom levels. Keep editable sources outside generated output.

For authored props retain separate parts and bevels, bake AO into COLOR_0 and use restrained PBR. For textured heroes check real UVs, high-resolution color and normal detail. Preserve skeletons and animation clips in a separate rigged-character pipeline. Declare the expected live population and action names, e.g. `"models":{"models/hero.glb":{"role":"hero","instances":1,"requiredClips":["idle","run"]}}`. Check the actual animation mixer, lighting, terrain, occlusion, camera transitions and load times in play. Inventory estimates alone do not measure GPU time.

## Executable playtest

Build a self-contained dist/index.html. Do not include design, review, source or credentials in dist. Put dist-relative paths for real images or models in `design/playtest.json` under assets. Use the blueprint playtest fields as the adapter between your own game state and `window.__gameReview()` or `window.__OHMYGAME_PLAYTEST__.snapshot()`. These functions must read live state. Never simulate progress in the test hook.

Write 3–30 ordered cases spanning meaningful inputs, a win and restart. Include loss and recovery when applicable. Use the active genre's assertions from the blueprint. Include a genuine detail transition marked detail. An input uses normalized x/y or key, with a phone x/y override for keyboard controls. Phone inputs use touch. Supported gestures include tap, hold, drag (toX, toY), and touch cancel. Use durationMs and waitMs for timing. For a horizontal phone layout set orientation to landscape. Run an active stress scene with profileMs 30000–60000 before release. Separate long profiles replay through the detail input. Compare p95, p99, memory, assets and cold starts with previousBenchmark. Reuse its regressionChecks. Test on a physical target device as well.

Example of a single card input

    {"x":0.25,"y":0.3,"phone":{"x":0.25,"y":0.3},"detail":true,"expect":{"phase":"playing","first":0,"matched":0,"turns":2}}

The playtest version is 2. Keep unresolved issues in blockers. In visualChecks record artDirection, graybox, assets, lookDevelopment and audioAndFeedback. For 2D add spriteReadability and inputAndScaling. For 2.5D add projectionAndPicking, depthAndOcclusion and elevationAndCollision. For 3D add cameraCollision, lighting and materials. Each record has status (passed, failed or untested), observation and evidence (overview, closeup, gameplay, viewportComparison, assetReport or spatialReport). Base observations on actual inspection. Replace old free text only after rechecking. A failed example is shown below.

    {"status":"failed","observation":"The orbit camera passes inside the wall.","evidence":"closeup"}

## Repair and sign-off

Run the blueprint verify command from the project root on Node 22.19+. Read review/status.json on failure. Within the current task repair the actual problem and retest, up to three changed candidates. A repeated candidate consumes no extra repair. Stop on blocked. Use --reset only after an explicit request for a new round. Inspect the ZIP, screenshot set, gameplay clip and measurements. Report missing audio or unsupported device testing. Check with check_first_level. Wait for the person to explicitly approve that exact build at 10/10. Never edit approval files or publish externally without separate authorization.

Before expansion call check_first_level with expansionBuildId. Wait for approved-for-expansion. Preserve all first-level blueprint fields except levels, data/level-01.json and the original cases. Append level-02 to levels and add data/level-02.json. Append input cases with level and expect.level both set to level-02. Repeat for consecutive levels. Rebuild dist, replay the first scene and all new cases and request a decision on the complete package. A change to first-level rules or its contract needs a fresh single-level approval. The host retains the approved first-level snapshot separately.
