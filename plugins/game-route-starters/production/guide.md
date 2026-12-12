# Production route

Put static GLB inputs under art-src/static and transparent PNG layers under art-src/sprites. Execute the blueprint processAssets command before the build. Use --chroma-green only on intentionally green-keyed input. The --iso option adds orthographic sprites. Reference assets/processed outputs in the actual scene. This is a generated directory. Keep original work outside it. Never run the static pass on rigged characters.

Use the selected rendering and engine. Read the blueprint, then reconcile the proposed objective, data, palette and controls with the person's actual idea. Replace conflicting defaults. Freeze the camera, scale, UI readability and one style reference first. Implement one scene. Reuse starter/mechanics.mjs or adapt it to the final rules. Use data/level-01.json for gameplay values. Trigger feedback on real events, test animation anticipation, impact and recovery. Compare against previousBenchmark when available.

Use original assets. Use local tools only. Convert static props with the blueprint Blender command before packaging. Preserve rigged animation separately. Inspect the overview and a detail view for scale, atmosphere, silhouettes, shadow contact and style consistency. Do not invent inspection notes.

Build a self-contained dist folder with index.html and local assets. Expose window.__gameReview() returning a serializable object with stable fields such as phase, hp, score. In design/playtest.json list actual dist-relative assets and at least three ordered cases. Use normalized x/y or key, optional phone coordinates, waitMs and expect (top-level state values). One case must enter a real close-up or detail view and set detail to true. Cover meaningful interaction, completion or defeat, and retry. Verify hand-tuned difficulty and touch behavior separately.

Example case

    {"x":0.5,"y":0.7,"phone":{"x":0.5,"y":0.8},"waitMs":500,"expect":{"phase":"playing"},"detail":true}

In visualChecks record observations for artDirection, graybox, assets, lookDevelopment and audioAndFeedback. Add spriteReadability and inputAndScaling for 2D, projectionAndPicking, depthAndOcclusion and elevationAndCollision for 2.5D, cameraCollision, lighting and materials for 3D.

Run the verify command in design/level-blueprint.json with Node 22.19+ from the project root. On failure inspect review/status.json and the console, repair the relevant source and rebuild. Retry up to three times. Stop on blocked. Only use --reset after the person requests a new round. Deliver review/level-01.zip, screenshots, gameplay clip and performance results. Request explicit 10/10 approval in the workspace. Do not edit receipts or bypass review. Expand only through the approved expansion action. Do not publish externally without separate explicit authorization.
