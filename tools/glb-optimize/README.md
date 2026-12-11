# GLB optimizer (standalone)

A small command-line tool for the game GLB files OhMyGame and its 3D providers produce. It is **not** part
of the OhMyGame app and adds nothing to its dependencies; it has its own `package.json`.

What it does to each file: removes duplicate and unused data, welds vertices, quantizes attributes, and
writes meshopt-compressed GLB. With `--max-tris` it also simplifies geometry down to a triangle budget.
Skins and animation clips are compared before and after, and the run fails if either changed.

```powershell
cd tools/glb-optimize
bun install            # once

# Write optimized copies to another folder; inputs are never overwritten without --in-place
node optimize-glb.mjs path\to\models --out path\to\optimized

# Enforce a triangle budget (only files above the budget are simplified)
node optimize-glb.mjs path\to\char.glb --out optimized --max-tris 30000
```

## What to expect

Tested on 11 models already produced for the `ai生成` project (meshopt-compressed, 0.7-2.8 MB each):

| Case | Result |
| --- | --- |
| Cleanup and recompress | 2.84 MB to 2.82 MB, 48,076 triangles unchanged. Those files were already optimized. |
| `--max-tris 30000` on a 48,076-triangle character | 48,076 to 30,000 triangles, skin and all 5 clips still present, 2.84 MB to 2.68 MB |

Two things this does not do:

- **Texture size.** In the models above, textures are about 50-85% of the file, so geometry work saves little
  download. Reducing or compressing textures (smaller sizes, KTX2) is the lever for size and is not done here.
- **Check how it looks.** Simplifying a skinned mesh can distort deformation. Load the result in the game
  and play the clips before replacing a shipped model.

Targets for budgets are in `integrations/skills/ohmygame-studio/SKILL.md` (Game-ready 3D assets).
