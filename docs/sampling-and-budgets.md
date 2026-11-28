---
title: Sampling and budgets
parent: Rendering internals
nav_order: 3
---

# Sampling and budgets

Every frame draws every row you loaded, in every heat mode, from any camera angle and distance. The rows a frame draws never depend on the camera: the same data and settings give the same heat from every view, apart from what is really hidden behind the level. To keep frames smooth the viewer lowers the heat's resolution and counts rows in a compute pass ([Heat binning](heat-binning.md)); it never leaves rows out. A load too large for memory is reduced once, as it loads (some whole matches, or 1 row in N), and the view says so.

The sampler below (a budget of sprites a frame, each standing for several rows) is still there for the developer tools, where it is how the accumulator is tested.

## Performance panel controls

| Control | Default | Range (jog) |
|---|---|---|
| **Draw every row each frame** (developer tools) | on | Off: the sampler, with *Sprites / frame* as a real ceiling. |
| **Adapt the resolution** | on | |
| **Target FPS** | 60 | 20-240 (1000) |
| **Starting sprites / frame** (adaptive) or **Sprites / frame** (developer tools) | 4.00M | 65,536-268,435,456, logarithmic (268,435,456) |
| **Heat resolution** | 100% | 25-100%, multiplied by the adaptive stage-two scale |
| **Progressive refinement** (developer tools) | on | Off: every frame is a fresh single-frame estimate (useful to see the raw sample). |

See also [Performance panel and stats overlay](performance-and-stats.md).

## For developers

### Candidate rows

Rows are stored in ascending time. The timeline window [*lo*, *hi*] becomes a row range with two binary searches over the time column ([`candidateRange`](https://github.com/Holdi601/3DHeat/blob/main/src/render/sampling.ts)); without a time column every row is a candidate. These are the **Rows in window** of the stats overlay. Per-row tests - filters, groups, split, culling, slice, lifetime - happen later, in the shader; a row that fails costs one vertex invocation and no fragments.

### The sampling plan

[`planFrame`](https://github.com/Holdi601/3DHeat/blob/main/src/render/sampling.ts) divides the candidate range into **blocks of 4,096 consecutive rows** and picks how many to draw from the frame's sprite budget:

- If the budget covers every block, all are drawn - the frame is exact.
- Otherwise blocks are taken at an even stride across the range, offset by a jitter that advances by the golden ratio every frame, so successive frames cover different blocks and the union fills in evenly. This is a **stratified** sample: every part of the time range is represented in every frame.

Each drawn row's heat is multiplied by **candidates / submitted**, so the expected heat of a frame is exact at any budget; only the noise depends on the budget. Rows live in chunks of 8,388,608 (see [GPU memory residency](gpu-memory.md)); a block is split where it crosses a chunk, and each chunk gets the list of block starts it must draw.

One plan can carry at most 65,536 blocks - 268,435,456 sprites - because both backends hold a fixed 65,536-slot block-start buffer. A request for more is capped there, and the shortfall shows up honestly as more frames to converge.

### Draw every row each frame

**Draw every row each frame** (default **on**, and only the developer tools can turn it off): every frame draws every row it is responsible for, in every heat mode - heat, difference, teams, lines, direction, rate, the rows Paint and Cloud are built from - whatever the camera does (up to the 268M a plan carries, more than a tab can load).

The reason: a camera move discards the accumulation, so a moving frame shows only what it drew. A sprite cap steered by the heat's GPU time used to stand here: it cut the rows a frame drew when a view turned onto dense data, scaled with the sprites' size on screen and ramped a new scene up from a few hundred thousand. Which rows a moving frame drew then depended on the camera's angle and distance, and with small sprites tracks came apart into dots - different ones from every pose (2026-11-28). It is gone. The frame's cost is held without leaving rows out:

- **Binning** counts every row in a compute pass at a fixed cost per row, whatever the sprites' size ([Heat binning](heat-binning.md)); it takes over on large loads.
- **Resolution** follows the sprites' size and the heat's cost (`HeatLevel`, down to a sixteenth); a large sprite drawn coarser loses nothing a smooth kernel had.
- **Tiles** carry loads too big for rows (Stage 6); the view names their level.
- What memory cannot hold is left out **once, as it loads** - some whole matches, or 1 row in N - and the Source panel says so ("52 of 120 matches loaded", "every 4th row"). Rows that did not fit on the graphics card are named in the corner of the view.

What a full plan costs, measured on a high-end desktop GPU at a 4K canvas with a large level, sprites of 1 m radius (a pixel or two): roughly 100M sprites a frame at 30 fps, 200M at 15 fps, and the 268M maximum at about 12 fps when splatted; binned, a row costs the same at any size. `npm run check:visual -- --only=rows` checks that a moving frame draws every row, from eight poses near and far, in every heat mode.

Off (developer tools): *Sprites / frame* is a real ceiling, and the view converges over a few still frames.

### The adaptive budget

**Performance → Adapt the resolution** (default on). With every row drawn it controls the heat's resolution only: `HeatLevel` keeps a sprite near 16 texels of radius and trims that towards 8 while the heat's GPU time is over its share of the frame, and back while there is room. Rows are never cut. Off, the resolution is the user's alone.

With the sampler (developer tools: *Draw every row each frame* off) the adaptive budget also tunes the sprite budget to hold **Target FPS** ([`BudgetController`](https://github.com/Holdi601/3DHeat/blob/main/src/render/sampling.ts)), as follows. It is idle in box replay and during video renders.

The input is the frame time, smoothed (90% previous + 10% new, with single frames capped at 2 s), against a target of 1000 / max(15, target FPS) ms.

**Stage one - sprites.** Each frame the budget is multiplied by `1 + (target / frame - 1) × gain`, with a gain of 0.35 when too slow and 0.08 when there is headroom, clamped to a factor of 0.5-1.25 per frame and to 65,536-268,435,456 sprites.

**Stage two - resolution.** Only when the budget is already at its floor and frames are still more than 10% too slow does the heat buffer's resolution drop, by 8% per frame, down to 25% of the canvas; it recovers by 4% per frame while there is 30% headroom. Fragment cost falls with the square of the resolution, which is nearly invisible under a smooth ramp. (Measured on software rendering with 10M rows and oversized sprites: 141 ms → 17 ms per frame.) The scale is rounded to sixteenths; the overlay's *Heat res* shows it.

**Giving up.** A slow frame looks the same whether the sprites caused it or a heavy level did - there is no per-pass timing. If the budget sits at its floor and frames stay below 70% of the target for 30 frames, the sprites were not the cost: the controller switches to **climbing**, multiplying the budget by 1.5 every 14 frames and restoring the resolution, as long as frame time stays within 1.5× of what it was at the floor. A climb that makes things worse than that cuts back to 60% and resumes normal control; reaching the target ends the climb.

With the adaptive budget off, the budget is simply **Sprites / frame**.
