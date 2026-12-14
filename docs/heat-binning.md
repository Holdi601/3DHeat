---
title: Heat binning
parent: Rendering internals
nav_order: 8
---

# Heat binning

On WebGPU, the heat of a large load is binned instead of splatted: each row adds its weight to a screen grid, and one pass then lays the sprite's kernel over that grid. The picture is the same, and a moving frame can draw every row instead of a sample of them.

## Why

Splatting draws one triangle per row and lights every texel the sprite covers. At a pixel or two per sprite that tops out near 2 × 10⁹ rows a second, the vertex stage's limit. So at 60 fps a frame can draw only about 3 × 10⁷ rows exactly, and a moving view of 100 million rows draws a sample, which shows as grain. Binning costs a row a few atomic adds, whatever its size. The fold then costs the grid's texels times the kernel's footprint, whatever the row count.

## What is binned, and what still splats

| Case | Path | Why |
|---|---|---|
| Heat, team colours, difference (any split, sides normalised or not), value weight | Binned | What a row adds is linear in its weight, so a cell's sums carry it exactly |
| Perspective (every row its own radius) | Binned | A cell keeps its rows' mean radius, and the rows in one texel are at nearly one depth |
| Clamps, zoom invariance, lifetime fade, time window, slice, volumes, filters, culling, ground projection | Binned | Per-row rules, run by the same shader code as the splat |
| Sprites larger than 32 heat texels | Splatted from a list, in the same pass | A wide kernel costs the fold the square of its reach on every texel |
| Sprites across an occlusion edge (a wall's or a hill's outline, the ground in front of them seen from low down) | Binned with their depth, in a class of their own | The splat dims part of such a sprite, per fragment: the fold tests each texel's depth against the row's (a crowded cell's against its nearest row's), as the fragment does. Splatting them from the list was 6.7M of 6.8M rows and 50-140 ms a frame on 17 real matches over their level |
| Line heat, directional wedges, the direction field, the rate map | Splatted | Their kernels are not one radial function of distance |
| WebGL2 | Splatted | No compute shaders |
| A software adapter (SwiftShader) | Splatted | Its GPU memory is the tab's; the grid on top of the rest crashed the page |
| Few rows (under a quarter per heat texel) | Splatted | The grid's fixed passes cost more than splatting so few |
| A grid over 768 MB (a 4K canvas with team colours at full heat resolution) | Splatted | Too much of the card for one pass |

`?heatbin=0` keeps every frame on the splat, and `?heatbin=1` bins wherever binning can. The path is decided again on every frame.

## How it matches the splat

- **The same rules per row.** The bin shader is the splat's vertex shader, cut from its source text at load time ([`heatBin.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/webgpu/heatBin.ts)). Filters, groups, the split and its sides, value weights, the lifetime fade, the slice, volumes, culling, the clamps and the zoom-invariant weight are therefore one piece of code in both paths.
- **The kernel averaged over a cell.** The fold does not place a cell's weight at its centre. It uses the kernel averaged over the cell, which is the expected splat of a row anywhere in that cell. A table of it is built on the GPU whenever the sprite shape changes.
- **A first-moment term.** Each cell also sums where in the cell its weight lies. The fold adds the kernel's first moment times that sum, which is exact when the rows thin out linearly across the cell. Without it, steep density edges and the difference mode (where large positive and negative sums cancel) were 1-3% off.
- **Sparse cells exactly.** A cell that holds no more than 8 rows keeps their positions (to 1/256 of a texel), weights and radii. The fold draws those rows exactly as the splat would. The rim of the data and one-sample-a-person views are then the splat's, texel for texel.
- **Wide sprites splatted, straddling ones binned with their depth.** Sprites larger than 32 heat texels go to a list. Sprites whose visibility differs across their footprint (tested at the centre and at 8 points on the rim) are binned in a class of their own with their depth (a sparse cell's rows each with theirs, a crowded cell's at its nearest row's), and the fold tests that against each texel's scene depth, peeled layers and structure depth as the splat's fragments do (`probe-heat-binning --parity`: the ground seen from low down and a wall seen from low down within 0.15 %, SSIM 0.9999). The splat's own shader draws that list in the same pass. The list has room for every row of the frame's plan: it starts at 4 million rows and grows with the plan to as many rows as the card's limits allow in one storage binding and one buffer (the device asks for the adapter's own limits: 2 GB, 536 million rows, on an RTX 5080), so the whole plan is listed in one round; only on a card whose limits hold fewer rows than the plan is it binned and splatted in rounds that each fit. No row is ever turned away (until 2026-11-29 a fixed list of 4 million rows overflowed on 17 real matches, 6.8M rows, and binned the rest approximately). The native viewport logs the card's limits and the most rows the list can hold at start (and each time the list grows); Memory > developer tools shows the list's size against that. Its profile (`HEAT3D_VIEWPORT_PROFILE=1`) logs `listAskedK`, `listedK` and `listOver` (rows turned away, 0), and `planned` (the rows the plan draws); `native/tools/probe-native-viewport.mjs` fails a case where `planned` is not every row on the GPU or `listOver` is not 0. Until 2026-11-29 the limit was 16 texels: in a close perspective view of 200M rows that listed up to 700,000 rows a frame and their splat took up to 37 ms; at 32 almost none are listed, and the fold stays near 1.5 ms.
- **Fixed point.** The sums are 64-bit integers built from 32-bit atomics. Rounding is stochastic, so a row lighter than one step still adds its weight on average.
- **Gathered by cell first.** The 256 rows of a workgroup are first summed by cell in workgroup memory (exact 32-bit integer sums, rows under 2²³ steps each); one invocation a cell then adds those sums to the grid. Rows that land together cost the grid one atomic a cell and channel instead of one a row. The atomics into the grid were most of the bin pass's time (200M rows: 12-16 ms of 16-24 ms on an RTX 5080).

## Parity

`node tools/probe-heat-binning.mjs --parity` converges one synthetic load with each path, in every case binning takes, and compares the heat fields. It checks p50, p90 and p99 of the texels the splat lit, and SSIM of the fields as the ramp shows them. It exits 1 when any case drifts past 1% or under SSIM 0.99. Measured on 2 million rows at 1280×800 on an RTX 5080:

| Case | Worst of p50/p90/p99 | SSIM |
|---|---|---|
| Heat, perspective / orthographic | 0.06% / 0.07% | 1.0000 |
| Radius 2 (sprites at the 1 px floor) | 0.95% | 0.998 |
| Radius 30 / radius 150 (list) | 0.15% / 0.07% | 0.9999 / 1.0000 |
| Min clamp 3 px, max clamp 1.5 px, not zoom-invariant | 0.32% / 0.58% / 0.25% | ≥ 0.999 |
| Hard disc, curve ramp, ground projected, half resolution | ≤ 0.39% | ≥ 0.9996 |
| Team colours, all four channels | ≤ 0.71% | ≥ 0.999 |
| Difference (perspective, orthographic, sides normalised) | ≤ 0.44% | ≥ 0.9999 |
| Behind walls (heat, team colours, radius 30) | ≤ 0.74% | ≥ 0.9993 |
| Fixed window, lifetime fade | ≤ 0.12% | 1.0000 |

The totals of signed fields differ by more (up to a few percent of a net that is itself near zero). That is the splat's own variation: what a 1 px sprite adds depends on where in its pixel it lands.

## Cost

`node tools/probe-heat-binning.mjs --perf 20,100` measures frames under camera motion, zoom, radius change and playback, with the adaptive budget on and *Draw every row each frame*. Add `--dir` for Parquet files of `probe-row-ceiling.mjs`. On an RTX 5080 at 1920×1080:

| Rows | Path | Heat GPU p50 / p99, orbiting | Rows a moving frame |
|---|---|---|---|
| 20M | WebGPU splat, before | 3.7 / 5.7 ms | 38% |
| 20M | WebGPU splat, with the reserve | 7.4 / 11.5 ms | 46% |
| 20M | WebGPU binned | 0.7 / 0.8 ms | 100% |
| 20M | WebGL2 splat, before / after | 4.2 / 6.3 ms, 5.0 / 9.7 ms | 35% / 35% |
| 100M | WebGPU splat, before | 3.1 / 6.7 ms | 22% |
| 100M | WebGPU splat, with the reserve | 4.3 / 9.4 ms | 30% |
| 100M | WebGPU binned | 2.5 / 3.0 ms | 100% |
| 100M | WebGL2 splat, before / after | 3.3 / 5.7 ms, 3.0 / 6.1 ms | 6% / 7% |
| 300M | WebGPU splat, before | 2.5 / 5.1 ms | 4% |
| 300M | WebGPU splat, with the reserve | 5.8 / 9.0 ms | 8% |
| 300M | WebGPU binned | 1.9 / 4.2 ms | 50% |
| 300M | WebGL2 splat, before / after | 3.3 / 5.9 ms, 3.1 / 6.7 ms | 3% / 5% |

Binned, zooming, changing the radius and playing back cost the same as orbiting (at most 4.4 ms of GPU for the whole frame at 300M). At 300M the binned frame draws half the rows because of the draw plan's capacity (268 million rows), not because of their cost.

Frame times from `requestAnimationFrame` are reported too. On a loaded machine they show 33-35 ms spikes even with no data loaded, so the probe also gives the engine's own CPU time per frame and the GPU time of all passes. Those two say whether the app can hold 60 fps.

The fold gathers, for each texel, the cells whose rows reach it. A tile of 16 × 16 texels knows the widest reach of any cell within 32 texels of it, and each block of 4 × 4 cells knows its own widest reach. The fold reads no cell of a block that lies farther from the texel than that block reaches, and in the other blocks only the cells within reach. A few rows near the camera make a tile's reach wide, but the cells around them mostly reach a few texels, so the fold no longer pays the square of the widest reach on every texel. It skips only cells that add nothing to the texel.

**Close zoom.** Close in every texel holds rows and the sprites are 8 to 32 texels wide, so a texel still gathered hundreds of cells: the fold cost grew with the texels times the radius squared (28 ms at full resolution with 14-texel sprites, 100M rows). The resolve pass now also sums each tile's cells into coarse cells, 2 x 2 and 4 x 4 cells each: their channels' sums, their rows' mean position, mean, least and largest radius, and the rows' spread round the mean (its second moment). The fold reads a coarse cell as one tap where every row in it is at least four times as wide as the cell (`FOLD_COARSE_RATIO`), the texel is at least one cell away, and every row's sprite covers the texel (or none reaches it): the kernel at the mean, plus the spread through the kernel's curvature there (the next term of its Taylor series). Where some of its rows end before the texel and some do not, a point for them is wrong by their rim (about 0.5% of the heat, all of one sign), so those are read cell by cell; rows across a depth edge too. On 4 million synthetic rows at 2560 x 1440 (`tests/fold_cost.rs`), sparse cells, the fold took 17, 56, 117 and 204 ms with 8, 16, 24 and 32-texel sprites cell by cell, and 15, 30, 48 and 65 ms with the coarse cells; full cells (one row's sums a cell) gain little (13.3 ms at 16 texels either way), the rim's cells being most of what is read. `tests/presum.rs` (`coarse_fold_is_the_cells`) draws heat, team heat and Difference at 8, 16 and 24 texels with and without the coarse cells, from the rows and from the sums, and fails above 2% of the peak or 0.5% of the heat: heat 0.31% / 0.03% at 8 texels, 0.09% / 0.00% at 24; Difference 0.56% / 0.23% at 8 texels, 0.76% / 0.36% at 16. Without the spread's term the error was 0.6% of the heat, every texel too high. `HEAT3D_FOLD_RATIO=0` in the app turns the coarse cells off.

The cheaper fold then let the heat level climb to sprites of 16 texels close in, and in perspective the rows by the camera were several times that: past 32 texels they leave the bins for the list and are splatted one by one, two million of them took a frame 300 ms. The level (`HeatLevel`) therefore also keeps the nearest rows' sprites within 32 texels (`HEAT_LEVEL_NEAR_TEXELS`), the nearest measured from the data's box as the app's sums do, not from its floor (rows on a level above it were three times the floor's sprite); never below typical sprites of 4 texels. Close in at 100M rows (CS2-sized map, RTX 5080) the frame's GPU p99 went from 25 to 28 ms to 10 to 13 ms in every heat mode ([Capacity benchmark](capacity-benchmark.md)).

The GPU memory is about 130-200 bytes per heat texel, depending on the mode: the sums, the counts, the sparse cells' rows, and the grid's float copy. At 1920×1080 that is 290-430 MB, outside the GPU budget for row data. It is allocated on first use, and the grids of the last two heat levels are kept, so a step of the level allocates nothing. After 120 drawn frames without binning (line heat, a small load) all of it is given back.

## The regulator's reserve

Where the GPU times every pass (WebGPU), the heat's budget is 62% of the frame less what the level, the composite and the other passes took. Before, the heat alone got 45% less a quarter of the scene. The cap also grows from under seven tenths of that budget, up to 0.85 of it, where it used to grow only from under half, up to seven tenths. That had left the heat at a quarter of the frame and the GPU idle for the rest. Where the heat is binned, a radius or zoom change no longer moves the cap, because a binned row costs the same at any size. On WebGL2, where only the heat pass is timed, the share stays at 45%.

## Pre-summed heat in the desktop app

Binning costs a frame its rows: at 400 million rows the bin pass alone is about 37 ms. Zoomed out, though, a sprite covers many of the load's cells, and every row in a cell lands in the same few heat texels. The desktop app therefore sums the load once, after it is loaded, and draws a zoomed-out frame from those sums: the frame then costs the cells it draws, not the rows behind them.

- **What is summed.** The load's box is cut into cells, 4096 on its longest axis at the finest level, and each coarser level halves that, down to a few cells. A cell is kept per group (team) where its rows have one, so team colours, Difference and the group toggles stay exact. Each cell holds its rows' position sums (so it is drawn where its rows lie on average, not at its centre) and its row counts over time, as prefix sums over up to 32 time leaves of the load's rows. A cell with no rows takes no memory: the cells are found by a hash on the GPU.
- **Time stays exact.** A frame's time window is its whole leaves, read from the prefix sums, plus the rows of the leaves it cuts, drawn as rows. Playback and the window's ends are therefore those of the rows.
- **The level is picked before the frame.** The coarsest level whose cells are at most one eighth of the sprite's radius is drawn (the radius the sprite has after the pixel clamps, and in perspective at the farthest corner of the load's box), with a 20% band so a slow zoom does not flip between two levels. The sums are used only where the cells plus the cut leaves' rows are at most half the rows the frame would draw; the frame plan is otherwise the rows', as before. All of it is known before the frame is recorded.
- **A value weight, a split by a column and filters on one column.** A frame weighed by a value is drawn from sums of the values (each leaf holds the values' sum in 64-bit fixed point, a power-of-two scale that puts the largest value at 2^30 steps, so every row's value is exact in it; the cells' positions are weighed by their rows). A frame split by a column, or filtered on one column, is drawn from sums that keep that column's value as a lane of each cell: every row of a cell then has the same value, so the split's sign and the filter's test of the cell are those of each of its rows (a category filter, a range of the column, a split by categories or by ranges, and all of them weighed by a value). The lane needs whole numbers from 0 to 1023 (a category column, a weapon, a map); the sums are built again when the frame needs another column or weight, once the load is still, and frames draw the rows meanwhile. A lane takes 8 bytes a cell (its value, and its copy as the split's column), a value weight 4 (the cell's rows); fewer leaves are kept to fit the same budget. **Off by default for now** (`HEAT3D_PRESUM_LANES=1` builds them): in their GPU test (`lanes_and_values_are_the_rows`, ignored until fixed) the count pass reads the test's columns as not whole and not a number after the first builds of a load, so these frames draw the rows until that is found.
- **The rows where the sums cannot say it.** Lifetimes (each row's own life and fade at the playhead: a cell's rows each fade at another time, so no sum over a leaf is their heat), volumes (they cut sharply inside a cell), filters on two or more columns, or a split and a filter on different columns (a cell would need a lane for each pair of values: as many cells as rows), a lane column of fractions, negatives or more than 1024 values, team colours or Difference on a load with more than 64 groups (whose sums hold the groups together), a sampled plan, rows not on the card, a time window inside one leaf, and a view so close that the cells would be coarser than the sprite are all drawn from the rows. `HEAT3D_PRESUM_WHY=1` logs which, and the snapshot's `presum` field says what was drawn and why (`HEAT3D_PRESUM=off` turns the sums off, `=on` uses them wherever they can be).
- **How close.** A cell drawn as one row with its rows' mean position differs from its rows by less than its own spread, which is at most an eighth of the sprite. `native/crates/viewport/tests/presum.rs` draws a synthetic load from the rows and from the sums and fails above 2% of the peak in any texel or 0.5% of the total heat. It measures, at the default eighth: heat 0.00% peak / 0.03% mean, team colours 0.04% mean, Difference 0.07% / 0.05%, a window cutting leaves 0.03%; across a 24-step zoom in flat and in perspective, every step within the bound. At a quarter of the radius the error is 0.3% / 0.4%, at a half 2.4% / 1.6%, which is why the default is an eighth.
- **Built in steps.** The sums are built on the GPU at up to 32 million rows a frame, once the load has been still for 20 frames: two passes over the rows (finding the cells, then summing them) and one per level, so 400 million rows take about 30 frames, and those frames draw the rows. Adding or removing rows starts it again. Loads under 4 million rows are not summed, and where the finest level would hold more than a quarter as many cells as rows, it is built one step coarser.
- **Memory.** A cell costs 8 + 4 × leaves + 4 bytes (its position sums, its prefix counts, its drawn weight): 140 bytes with 32 leaves. The sums take at most 1 GB (`HEAT3D_PRESUM_BYTES`) and at most half of what the card has left beside the rows; where that is short, fewer leaves are kept (the coarser levels are budgeted as many cells again as the finest), the coarsest levels are left out where they would still pass it, and below 512 MB of room none are built. Their size follows the cells the load fills, not its rows. While they are built a hash of 12 bytes a slot (at most 16.8 million slots) is held as well and given back after.
- **In the browser.** The browser's WebGPU renderer builds the same sums with the same shader (`src/render/webgpu/presum.ts`, exported to the desktop app as `wgsl/presum.wgsl`; `presumGpu.ts` drives the build) and draws overview frames of plain heat, team heat and Difference from them the same way. It stays within the browser's caps: the sums take at most 256 MB and half of what the page's GPU budget has left, a hash of at most 8.4 million slots, and no build below 64 MB of room. In the browser the sums count rows only: column filters, a value weight and a split by a column draw the rows there (their columns are packed for the splat on the CPU, not held on the card per chunk as in the app). Every entry point of the shader binds at most 8 storage buffers (WebGPU's default), which a vitest checks. No dispatch binds one buffer to two written bindings (WebGPU refuses it, and with it the frame), and a key gives up after 512 slots, the rest of the count stopping once one has: with 4096 slots and no stop, the first count of 100M rows, too fine for the browser's hash, hung the graphics card.
