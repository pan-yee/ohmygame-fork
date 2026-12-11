---
name: diorama-3d-sandbox
description: Plan, build and verify 3D miniature exploration, riding, sand-table tower defense, or hybrid exploration and defense in OhMyGame.
---

# 3D diorama sandbox

For a new game or substantial redesign, write `design/diorama-blueprint.json`
with `gameplayMode` set to `explore`, `defense` or `hybrid`. Read existing
`design/level-blueprint.json` or `design/td-blueprint.json` as source material
when updating an older game and preserve its coordinates and behavior.
Keep focused fixes scoped. Pure 2D games follow their own gameplay workflow.

## First-level sign-off

For a production 3D brief, limit work to one playable first level. Use one
shared terrain, gameplay view and performance target for all reviews. Before
making later levels, level variants or bulk asset batches, present the first
level in a packaged or representative real-time build and ask the person to
explicitly approve and give that exact build a 10/10 score. Wait for their decision. Record any
changes requested, and request fresh approval after a material change to the
baseline.

- Lock art references, palette, composition and target device. Approve route
  readability, scale, player feedback and cameras in the graybox.
- Review representative final assets in the level. Check structure, bevels,
  UVs and texture density, AO, PBR, collision, and LODs where used. Review
  skinning, locomotion and actions for animated characters.
- Refine layered terrain, contact shadows, lighting, post-processing, VFX,
  sound and UI from the normal gameplay view and close up. For a Godot
  project, use its configured native renderer and check teardown.
- Capture the gameplay loop, an overview and a close-up from the actual build.
  Include asset and playtest reports, device frame times and memory, plus
  open defects or unverified behavior. Ask for sign-off only after the
  blocking findings are resolved and show the exact build identifier.
- The person decides visual approval. Preserve the evidence and their
  explicit response. The approval check only accepts a separate human
  receipt tied to the same build and current evidence.
- When the OhMyGame source checkout is available, run
  `node scripts/check-first-level.mjs <game-workspace>` there before
  presenting the level. After explicit approval, preserve the receipt in
  the game workspace and run the same command with `--expand <build-id>`
  before producing later content. Use the source checkout's Game Production
  Pipelines guide for the review and receipt fields.

## Implementation

1. **Shared map.** Record bounds, meters per unit, model footprints, named
   `routes[]` and typed XYZ `nodes[]`. Link route IDs to breadcrumbs and enemy
   paths wherever they share a trail. Mark spawn, mount, collectible, portal,
   build-slot and base anchors that apply. Record trigger radii and transitions.
   Keep runtime content under `data/`.
2. **Mode data.** For exploration, define walking, mounting, interaction input,
   goal requirements and HUD bindings. For defense, define legal slots,
   economy, tower stats and tiers, at least three progressive waves for a
   full level, and optional between-wave three-choice cards. For hybrid, define
   when exploration rewards enter the defense economy, how the player starts
   a wave, whether the hero can move during combat, and when exploration
   resumes. Award completion rewards once.
3. **Asset brief and shared look.** Derive a per-asset brief before modeling:
   asset ID and role, silhouette and structural parts, dimensions and ground
   pivot, material and roughness targets, triangle and texture budgets, and
   close-up and gameplay acceptance angles. For rigged humanoids add an
   approved full-body A-pose, required actions, and extra consistent views
   when silhouettes or hidden surfaces need them. For Blender hero props,
   keep the editable structural parts and micro-bevels, bake Cycles AO to
   a color attribute, and verify nonconstant grayscale data in GLB
   `COLOR_0`. Keep base tint separate from AO for in-engine comparisons.
   Record an asset report and paired close-ups before repeating the pipeline.
   Sign off one playable scene with layered terrain, PBR
   materials, hemisphere fill, a warm shadow-casting key, a cool rim and
   restrained perimeter fog. Instance repeated compatible props and verify
   GLB dimensions, ground pivots, local textures and packaged paths. Measure
   triangles and mobile frame time. Aim for at most 30,000 triangles per
   major character and 3,000–8,000 for background actors and small props.
   Reuse assets and generate batches only through existing entitlements or
   local tools without extra paid API calls.
4. **Cameras and runtime.** Supply a follow pose from the current actor and
   a tactical pose with a 45–60 degree elevated view and bounded pan and zoom.
   Use `DioramaCameraRig` to blend poses by elapsed seconds and raycast the
   interpolated arm against terrain and large props, excluding the controlled
   actor. Keep mounted pose transitions and dismount clearance in the game.
   Use `DioramaSandboxCoordinator` for phases and delegate the active systems
   to its adventure and defense controllers. Install the SDK with
   `game_sdk_setup({ gameplayOnly: true })` when available. Pool projectile
   visuals, hit sparks and damage or loot text. Keep range rings contextual.
5. **Verify incrementally.** Check lighting, camera clipping and closeups
   first. Test mounting and triggers for explore, legal slot placement,
   economy, combat and cards for defense, and reward, camera and phase
   transitions in both directions for hybrid. Use real key or touch inputs,
   state assertions, HUD screenshots and console diagnostics.
