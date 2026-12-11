---
name: game-route-starter
description: Create a first playable level from the OhMyGame home starter's chosen genre, rendering, engine, target and game idea.
---

Use the user's final Genre, Rendering, Engine, Target and Game idea values. The starter's initial values were recommendations. If an edited choice conflicts with the selected OhMyGame project type or an existing project's stack, explain the conflict before building. Do not silently substitute another engine.

Write a compact blueprint under `design/` that records the chosen route, playable objective, controls, core state transitions, asset requirements and acceptance cases. Reuse any existing blueprint, game SDK and applicable installed workflow. Apply the genre instructions in the starter only where they still fit the edited genre and idea.

Build one playable level. For 2D, verify scaling, feedback and legal input. For 2.5D, also verify scene picking, depth ordering and occlusion. For 3D, verify scale, camera, material readability, asset loads and performance. Run the project's available playtest with real input and record evidence and blockers. Present the first level for human review before expanding.
