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
3. **Shared look.** Sign off one playable scene with layered terrain, PBR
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
