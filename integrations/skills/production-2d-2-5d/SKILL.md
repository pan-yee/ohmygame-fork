---
name: production-2d-2-5d
description: Plan and polish the first playable level of a production 2D or 2.5D game, capture target-device evidence, and pause for human approval before expanding.
---

# Production 2D and 2.5D

For a new game or substantial redesign, define one playable first level,
its gameplay camera, minimum hardware and target aspect ratios, and approved
visual and audio references. Fill the level with production-intent content
before multiplying levels, characters or asset batches. Keep focused fixes scoped.

1. Lock the core loop and validate a graybox with the intended input.
   Record controls, progression, time to feedback, collision footprints
   and success and failure states. Put runtime content under `data/`.
2. Define art specifications per asset or sprite set. Include silhouette,
   scale, pivots, atlas padding, layers, frame timing and transitions.
   Separate collision from decorative pixels. Keep core interactions
   readable when effects overlap and reserve visual emphasis for meaningful
   feedback. Tune audio transients, levels, priorities and repeated sounds
   while playing the level.
3. In 2D, test the reference resolution, scaling or crop policy, sprite
   filters, HUD safe areas and tap targets on the desktop and narrow touch
   layouts the game supports. Check readability at native gameplay size.
4. In 2.5D, define a ground plane, projection, inverse picking and stable
   depth tie-breaker. Put pivots at feet and establish occluder, elevation and
   collision rules. Verify crossing sprites, partially hidden targets and
   overlapping route height at camera extremes. Test ramps or bridges when
   they are part of the world and compare mouse and touch picking.
5. Play the packaged level on the intended device. Record frame times,
   memory, loading, input, audio and teardown. Capture a viewport comparison
   and, for 2.5D, a spatial report with picking, sorting and occlusion cases.
   In the source checkout, check `design/first-level-review.json` with
   `node scripts/check-first-level.mjs <game-workspace>`.
6. Show the exact build, evidence and remaining issues. Ask the person to
   explicitly approve and give a 10/10 score. Wait for that decision.
   If they score it lower, refine the same level and show the revised build.
   Record only an explicit human decision, then run the checker with
   `--expand <build-id>` before starting any later content.
