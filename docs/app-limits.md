---
title: App limits
nav_order: 21
---

# App limits: where 3DHeat stops today, and why

Every limit 3DHeat has today, in the desktop app and in the browser, with the number as it stands, where it lives in the code, what you see when you reach it, and the idea to raise it. It is the work list for making 3DHeat go further: each change that raises a limit updates its row here, in [Capacity benchmark](capacity-benchmark.md) and in the headline of the README.

The numbers measured were measured on one PC (RTX 5080 16 GB, Ryzen 9 9950X3D, 64 GB RAM; [Capacity benchmark](capacity-benchmark.md#the-pc-it-was-measured-on)) with synthetic data. The rule for the desktop app: no limit but the hardware, and nothing wasted before the hardware is reached. A limit "fixed in code" in the app is therefore a bug to remove, unless the row says why it stays.

Kinds: **code** = a number fixed in the code; **machine** = worked out from this machine (free memory, the card's budget); **hardware** / **platform** = set by the card, the OS, WebView2 or the browser.

## The page (WebView2 in the app, the tab in a browser)

The app's window is a web page in WebView2, so the page's own walls apply to everything the page holds. The core and the native viewport (Rust) have none of them.

| Limit, where it bites | Today | Kind | Where it lives | Measured / derived | Symptom | Idea to raise it, expected gain | Status |
|---|---|---|---|---|---|---|---|
| Typed arrays one page holds; app and browser | about 12 GiB counted (15.75 GB measured before the page died) | platform, held as code | `src/data/memory.ts` `MAX_TAB_ARRAY_BYTES` | measured in WebView2 ([Memory and budgets](memory-and-budgets.md#in-the-app-and-in-a-browser)) | "Array buffer allocation failed"; the app keeps every k-th row in the page (`pageStep`) | a page-less app: the page holds no rows at all; removes the wall, estimated 8 to 15 weeks | open |
| One array or SharedArrayBuffer; both | under 2 GiB: a 4-byte column ends at 536,870,911 rows (the page copy in the app at most that) | platform | `memory.ts` `NATIVE_PAGE_ROWS`, `nativePageRowsFor` | V8's array limit | growth refused; the page copy thinned | page-less app (above); in a browser, columns split into segments as the 64-bit time column already is (`growable.ts` `SEG_ROWS`) | open |
| Parser threads, sharing one 4 GB V8 heap; both (app: formats the page parses) | at most 6 | code over platform | `memory.ts` `MAX_PARSER_THREADS` | crashes over 6 ("young object promotion failed"), d9531c98 | the page dies silently | parse in the core for every format (most already are, e7ea85f3); page-less app | open |
| Page copy of a core-built load; app | free RAM at 30 B a row, at least 10M, at most 536,870,911 rows; 140M (every 5th row) at 700M | machine + platform | `memory.ts` `corePageRows`, `MIN_PAGE_ROWS`; core `Dataset::new` `page_step` | `app-cs2-700M-*.json` (`load.page`) | page-side work (figures, analyses) sees every k-th row | make the copy optional (no copy for heat-only work); page-less app | open |
| Time sort in a browser | 400,000,000 rows | code | `src/data/sort.ts` `MAX_SORTABLE_ROWS` | the code | refused before the load, a stride offered | the core sorts in the app (4,294,967,295 rows, 32-bit row ids) | open (browser) |
| Page-to-viewport shared upload; app | 1 GiB a buffer, 256 MiB parts | code | `native/crates/app-tauri/src/viewport.rs` `UPLOAD_MAX`; `src/render/native/messageParts.ts` | the code | upload refused | rows go core to card directly already (`loader.rs`); only page-made data uses it | open |
| Figure overlay build; app and browser | was about 2 s of a blocked page per 20M rows, 48 s at 200M; now built in steps (longest task 57 to 78 ms at 100M to 200M) with its rows sorted in a worker, ready in 12 s at 100M and 21 s at 200M | page CPU | `src/match/overlayBuild.ts`, `overlayWorker.ts` | [Capacity benchmark](capacity-benchmark.md#measured-again-after-the-fixes) | a status line counts the rows and the sort; the view stays live | build it in the core from the core's columns (no page copy) | fixed in the app and the browser (2026-12-13) |
| Figure geometry a frame; app | was 0.8 to 1.6 MB a frame (trails made whole every frame past the motion model's 8M rows); now the trails are kept in the viewport: 26 kB a frame at 200 figures, about 120 bytes a figure (place and new trail points) | page CPU + IPC | `src/render/sampleTrailCurve.ts`, `native/keptTrails.ts` | [Capacity benchmark](capacity-benchmark.md#measured-again-after-the-fixes) | - | the figures' places worked out in the viewport from kept tracks, as the GPU figures already are | fixed (2026-12-13) |

## Host memory (RAM)

| Limit, where it bites | Today | Kind | Where it lives | Measured / derived | Symptom | Idea to raise it, expected gain | Status |
|---|---|---|---|---|---|---|---|
| RAM a row the core keeps; app | 28 B a row (x, y, z, time, lifetime, person 4 B each; team, source file 2 B each), in memory the page shares (no second copy while the page takes every row) | code | `native/crates/core/src/build.rs` `finish`; `core/src/dataset.rs` `held_parts` | benchmark `held.core` (2026-12-13, 100M to 400M rows) | free RAM runs out first: 700M rows stopped at the probe's 6 GB floor with 24 GB free before the load | keep x, y, z and time quantised as the card has them (12 B) and widen on demand for analyses: about 2x the rows; out-of-core columns read from disk | open |
| RAM peak while loading; app | 28 B a row kept + about 2.2 GB of file decoding (4 files of 10M rows at once) + one chunk's upload staging (100 MB): 50 B a row at 100M rows, about 33 B a row at 400M | code | `build.rs` `read` (`at_once`); `viewport/src/viewport.rs` chunk thread | `heat3d-ingest --dataset` (`memoryByPhase`); benchmark `memory.loadPeak` | - | - | improved: upload staging no longer piles up to the load's size (one submit a chunk, 2026-12-13, see below); the merge of runs already in time order replaces a full sort (no 8 B-a-row sort keys) |
| What the benchmark's "app private bytes" mean; app | they include the card's memory (Windows backs card allocations with commit): 17 B a row once loaded at 300M, of which 14 B are the card's | platform | - | `limiters.md` "Bytes a row" | the old "54 B a row in the app" was mostly not RAM | measure RAM as the machine's free memory before and the least during the load (`limiters.md` "RAM") | measured |
| Page copy past the page's wall; app | at 400M rows the page keeps every few rows in its own arrays (8.7 B a row) and the core's columns are its own (not shared) | machine + platform | `memory.ts` `corePageRows`; core `Dataset::new` `page_step` | benchmark `held.pageArrays` | - | make the copy optional (no copy for heat-only work); page-less app | open |
| The benchmark's safety stop; app | stops a load when free RAM falls under 6 GB | code (probe) | `tools/probe-capacity.mjs` `--min-free-gb` | the probe | "stopped, free memory under 6 GB" | none needed: it keeps the PC usable; less RAM a row moves it | kept |
| RAM budget of a core-built load; app | free + held - margin (5 % of installed, 2 to 4 GiB) | machine | `memory.ts` `detectBudgets` (`ramCore`), `checkCoreFit`, `CORE_BYTES_PER_ROW`, `CORE_PEAK_FACTOR` (40 B, 1.5x) | the code | a stride offered before the load | follows the RAM a row (above) | open |
| RAM budget in a browser | free + held - margin, at most 12 GiB; static: 60 % of `deviceMemory` (Chrome says at most 8 GiB) | machine + platform | `memory.ts` `RAM_SHARE`, `DEVICE_MEMORY_CAP_GIB` | the code | "won't fit", a stride offered | the desktop app | platform |
| Core table cache; tile and brick caches; app | a quarter of free RAM (at least 1 GiB); 8 GiB on disk each (env `HEAT3D_TILE_CACHE_BYTES`, `HEAT3D_BRICK_CACHE_BYTES`) | machine / code | `core/src/tiletable.rs` `cache_budget`; `core/src/service.rs` | the code | least-recently-used entries evicted | disk caches from free disk space | open |
| Figure model caches | app: a quarter of free RAM, at least 512 MB; browser at most 2 GB | machine / code | `src/figures/meshBudget.ts` | the code | rebuilt, evicted | - | fixed in the app (37ce63fc) |
| Vehicle and person hits | app: the core holds them until free RAM is under a reserve; browser at most 3.5 GiB | machine / code | `core/src/hits.rs`; `src/vehicle/mass/client.ts` `TAB_HIT_BYTES` | the code | "full", appends refused | - | fixed in the app (3c5a66e6) |

## Graphics card

| Limit, where it bites | Today | Kind | Where it lives | Measured / derived | Symptom | Idea to raise it, expected gain | Status |
|---|---|---|---|---|---|---|---|
| Card memory a row; both | 12 B a row (x, y, z, team in 8 B; time and lifetime in 4 B), chunks of 8,388,608 rows; with the heat's own buffers 14.2 B a row at 300M rows, 18.7 at 100M | code | `core/src/build.rs` `pack_positions`, `pack_times`; `render/types.ts` `CHUNK_ROWS` | benchmark `held.vram` (the card's allocations by buffer) | - | stream chunks from RAM (rows limited by RAM, not the card); 10 B a row by narrower team/time bits where the load allows | open |
| Heat bin list on the card; app | was sized to every row of the plan, 4 B a row (1.5 GB at 400M rows); now sized by what the frames ask, at least 4,194,304 rows (16 MB) | code | `renderer.rs` `list_capacity`, `list_need_after`, `HeatBin::read_list` | benchmark `held.vram` "heat bin list" | 400M rows as bars filled the card (13.99 of 16 GB) and the bars' pass took 79 ms; now 1.1 ms | - | fixed (5cdbeeac): card bytes a row 22.5 -> 18.7 at 100M; bars at 400M GPU p99 96 -> 1.8 ms |
| Card memory in all; app | 700M rows = 8.4 GB of rows plus the heat's buffers, peak 13.5 GB of 16 GB; then switching to bars lost the device ("GPU device lost: Out of memory"). The benchmark now names it: "card memory full" over 92 % of the card in use (all programs) | hardware | the viewport's buffers (`viewport/src/renderer.rs`, `renderer/world_heat.rs`) | `app-cs2-700M-*.json` (`errors`); limiter `vram` | the native renderer stops, the page's engine takes over; near full, every pass slows (Windows pages card memory) | budget the world grid against what is free; an out-of-memory never loses the device (wgpu memory thresholds, error scopes); out-of-core streaming | open; less likely since 5cdbeeac: the upload's staging is one chunk (100 MB), not the load's size, and the heat list 16 MB, not 4 B a row |
| GPU budget for rows; both | min(card, the OS's budget) - other programs - max(1 GiB, 5 % of the card) - level | machine | `memory.ts` `gpuReading`; `app-tauri/src/memory.rs` | the code | rows past it "not resident" | out-of-core streaming | open |
| Largest buffer, one storage binding; both | 2,147,483,644 B (RTX 5080, DX12) | hardware | `viewport/src/renderer.rs` `Renderer::new`; `lib.rs` `buffer_fits` | logged at start | chunk or pass left out and logged | - (chunks are 8M rows, 100 MB) | hardware |
| Largest texture side | 16,384 (level textures in the app at most 8,192) | hardware / code | adapter limits; `render/native/levelMessages.ts` `NATIVE_TEXTURE_LIMIT` | logged at start | textures scaled down | - | hardware |
| Heat list (rows splatted from a list); both | grows from 4,194,304 to 536,870,399 rows a round | hardware | `src/render/webgpu/heatBin.ts` `listMaxRows`; `renderer.rs` `list_max_rows` | logged at start | binned in rounds past it | - | hardware |
| Frame plan (rows a moving frame); browser | 65,536 blocks of 4,096 = 268,435,456 rows | code | `src/render/types.ts` `MAX_PLAN_BLOCKS` | capacity benchmark | a moving frame draws an even sample, "Drawn while moving" | the same growing table as the app | open (browser) |
| Frame plan; app | grows with the load (up to 2^31 blocks) | hardware | `renderer.rs` `ensure_block_capacity` | capacity benchmark | - | - | fixed (d47e09f6) |
| Binning grid; WebGPU and app | at most 768 MiB (130 to 200 B a heat texel) | code + hardware | `heatBin.ts` `BIN_MAX_BYTES`; `renderer.rs` | the code | that frame is splatted | - | open |
| World grid (bars, cloud, paint); both | GPU budget / 8, 64 to 768 MiB | machine + code | `src/render/worldHeat.ts` `worldBudget`, `maxCellsFor` | the code | coarser cells | - | open |
| Bars; both | 262,144 bars (WebGL2 65,536) | code | `src/render/worldBars.ts` `BARS_MAX` | the code | coarser bars | - | open |
| Track keys; both | 268,369,920 a buffer; app: half the GPU budget | hardware / machine | `src/render/gpuTracks/store.ts` `KEYS_PER_BUFFER`; `viewport/src/tracks.rs` | the code | tracks thinned | - | open |

## Frame time: rows at 60 and 30 fps (desktop app)

From the [Capacity benchmark](capacity-benchmark.md) (2026-12-13, camera always moving, every row drawn every frame, 60 Hz display). "Next step" is the first load that missed. Since 5cdbeeac the benchmark records each pass's GPU time (p50 / p99) and names the limit itself (`limiters.md`): `gpu:<pass>`, `vram`, `ram`, `cpu`, `page`, or `present` (frames late with the GPU and CPU work in time: pacing). The passes: **bin** counts every row into the heat's grid (cost per row), **fold** gathers each pixel's heat from the grid (cost per pixel and sprite size), **splat** draws lines segment by segment, **worldshow** draws the world grid (bars, cloud).

| Mode | 60 fps, CS2-sized / open map | 30 fps, CS2-sized / open map | Close zoom 30 fps | What stops it | Idea to raise it | Status |
|---|---|---|---|---|---|---|
| Heat, 3D spots | 100M / 50M (open map not re-measured) | 150M (the largest that fit the RAM free) / 200M | 5M / 1M | Overview since the pre-sums: the card's work no longer grows with the rows: GPU p99 6.1 ms at 100M, 6.0 at 120M, 6.2 at 150M (bin 1.1 / 1.3, fold 2.9 / 3.9 ms); 120M and 150M missed 60 fps by **present** pacing with that work in time. Before: **bin** per row, 100M GPU p99 14.8 ms (bin 10.4 / 11.3), 400M bin 36.5 / 37.7 ms. Close zoom (drawn from the rows): **fold** spikes (p50 3.0, p99 30 ms) | overview: the pacing (row below), then RAM; close zoom: pick the fold's resolution before the frame from the sprite size, not after a late one | overview done ([pre-summed heat](heat-binning.md#pre-summed-heat-in-the-desktop-app)); close zoom open |
| Heat, 2D map | 100M / 100M | 400M / 200M | 400M / 400M | Since the pre-sums GPU p99 4.3 ms at 100M, 4.1 at 120M and 150M (bin 1.0 / 1.2, fold 2.2 / 2.3 ms); 120M missed 60 fps by **present** pacing. Before: **bin**, 400M 30.7 / 31.4 ms | as above | overview done; pacing open |
| Team heat | 150M (the largest measured) / 1M | 150M / 50M | 2M / 1M | Since the pre-sums (one lane per team) GPU p99 7.4 ms at 100M and at 150M (bin 1.5 / 2.1, fold 3.5 / 4.7 ms), 60 fps held at both. Before: **bin**, 100M bin 12.3 / 13.3 ms, GPU p99 18.0. **fold** in close zoom (p99 30 ms) | RAM for larger loads; close zoom as above | overview done; close zoom open |
| Difference | 100M / 50M | 150M / below 50M by the presents | 5M / 1M | Since the pre-sums GPU p99 6.1 ms at 100M, 5.9 at 150M (bin 1.2 / 1.4, fold 2.8 / 3.8 ms); 120M missed 60 fps by **present** pacing. Before: GPU 82 to 99 % (400M: GPU p99 51 ms) | as above | overview done; pacing open |
| Lines | 5M / 1M | 5M / 10M | 5M / 10M | **splat** (per segment): 100M splat 132 / 184 ms in the pan, 148 / 179 ms in close zoom (re-measured 2026-12-13 evening; earlier 77 / 100 and 118 / 155) | segment density per cell for the overview, within a tolerance of the stroke's profile | open |
| Bars, cloud | 400M / 400M | 400M / 400M | 400M / 400M | the card's work is 1 to 2 ms at any load (worldshow 1.1 ms); at 400M the card was full before the heat-list fix (worldshow 79 ms); then RAM (700M: free RAM under 6 GB) | less RAM a row (above) | open (card memory fixed, 5cdbeeac) |
| Late frames with the work in time (pacing); app | - | - | - | bars and cloud at 100M to 400M: presents p99 20 to 36 ms with the GPU at 1.5 to 2.5 ms and the CPU under 1 ms, in some runs and not others (60 fps held in the first benchmark at 400M) | find what delays the page's frames (a page CPU profile in such a run) | open |
| Figure overlay | 20M / 50M (near) | 100M / 200M | 100M / 200M | the page's work per figure, now mostly the labels: from 1,000 figures the GPU places the figures (`GPU_TRACKS_FROM_OVERLAY` in `src/render/engine.ts`) and the page places each unit on the CPU only for its label (`src/render/gpuTracks/allTracks.ts`); with the labels on 4.1 ms a frame at 1,000 figures, 4.6 to 5.7 at 2,000 (run to run on a busy PC), 6.0 at 3,000, 10.4 at 10,000 (before: 8.2 and 12.8 ms at 1,000 and 2,000 on the CPU path, no labels from 3,000), presents p99 20.7 to 20.9 ms from 1,000 to 3,000 figures, 24.6 at 10,000; at 10,000 the labels' placing is about 5 ms of it; 400M (CS2-sized): free RAM under 6 GB, the overlay copies the page's rows (50.6 bytes a row where the GPU places the figures, 65.0 on the CPU path; was 81.6 on the GPU path, with a motion model it no longer builds) | the overlay built in the core as row indices, not a copy; the labels' placing for 10,000 units (a grid of the screen's free room instead of every unit tried) | labels at every size and the GPU from 1,000 figures fixed (2026-12-14); memory open |

## The browser

| Limit | Today | Kind | Where it lives | Measured / derived | Symptom | Idea to raise it | Status |
|---|---|---|---|---|---|---|---|
| WebGL2 heat | misses 30 fps at 10M rows (p99 54 ms, GPU 99 %) | platform (no compute shaders) | `src/render/webgl2/` | `webgl2-cs2-10M-*.json` | slow frames | WebGPU (Chrome, Edge) or the desktop app | platform |
| Loading 400M rows | 117 s in a browser tab, 19 to 22 s in the app | platform (the tab parses every row in JavaScript) | `src/data/loader.ts` | `webgpu-cs2-400M-*.json`, `app-cs2-400M-*.json` | a long load | the desktop app's core | platform |
| Rows a moving frame | 268,435,456 (frame plan, above) | code | `MAX_PLAN_BLOCKS` | capacity benchmark | sampled while moving | as the app | open |

## Loading and parsing

| Limit | Today | Kind | Where it lives | Symptom | Status |
|---|---|---|---|---|---|
| Distinct values a category column | 1,048,576 | code | `src/data/builder.ts`, `core/src/blocks.rs`, `core/src/derive.rs` `MAX_INTERNED` | the column is dropped | open |
| Groups, values offered as a filter | 4,096 (16-bit channel) | code | `src/render/types.ts` `MAX_GROUPS`; `core/src/build.rs` `MAX_GROUPS` | loaded without grouping | open |
| Ids in one filter mask | 65,536 | code | `render/types.ts` `FILTER_MASK_CAPACITY` | ids past it refused | open |
| Sessions listed | 100,000 | code | `builder.ts`, `build.rs` `MAX_SESSIONS` | the session column not listed | open |
| CSV fields a line | 4,096 | code | `src/data/csv.ts`, `core/src/csv.rs` `MAX_FIELDS` | - | open |
| Core server request / WebSocket message | 64 MiB | code | `native/crates/server/src/lib.rs` | refused | open |
| Rows the core sorts | 4,294,967,295 (32-bit row ids) | code | `core/src/sort.rs`; `memory.ts` `CORE_SORTABLE_ROWS` | refused | open |
| Loading speed, app | 400M rows in 19 to 22 s, 700M in 30 s | hardware (disk, cores) | `core/src/build.rs` | - | open |

Smaller caps of single features (dashboards, analyses, sessions, video, extractors) are listed in [Memory and budgets](memory-and-budgets.md) and on each feature's page.
