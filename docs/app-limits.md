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
| RAM a row in the app process; app | about 54 B a row at the peak (37.9 GB at 700M rows), against 12 B a row on the card; the core's columns alone are 30 B a row (x, y, z, time, lifetime 4 B each, person 4, session 4, team 2) | code | `native/crates/core/src/build.rs` `read`, `finish`; `core/src/dataset.rs` | `app-cs2-700M-*.json` (`memory.peakApp`) | free RAM runs out first: 700M stopped, 1000M ran out while loading | find and drop the extra copies (build transients, upload staging, page copy), see [Capacity benchmark](capacity-benchmark.md); target near 12 to 30 B a row: about 1.5 to 2x the rows | open |
| The benchmark's safety stop; app | stops a load when free RAM falls under 6 GB | code (probe) | `tools/probe-capacity.mjs` `--min-free-gb` | the probe | "stopped, free memory under 6 GB" | none needed: it keeps the PC usable; less RAM a row moves it | kept |
| RAM budget of a core-built load; app | free + held - margin (5 % of installed, 2 to 4 GiB) | machine | `memory.ts` `detectBudgets` (`ramCore`), `checkCoreFit`, `CORE_BYTES_PER_ROW`, `CORE_PEAK_FACTOR` (40 B, 1.5x) | the code | a stride offered before the load | follows the RAM a row (above) | open |
| RAM budget in a browser | free + held - margin, at most 12 GiB; static: 60 % of `deviceMemory` (Chrome says at most 8 GiB) | machine + platform | `memory.ts` `RAM_SHARE`, `DEVICE_MEMORY_CAP_GIB` | the code | "won't fit", a stride offered | the desktop app | platform |
| Core table cache; tile and brick caches; app | a quarter of free RAM (at least 1 GiB); 8 GiB on disk each (env `HEAT3D_TILE_CACHE_BYTES`, `HEAT3D_BRICK_CACHE_BYTES`) | machine / code | `core/src/tiletable.rs` `cache_budget`; `core/src/service.rs` | the code | least-recently-used entries evicted | disk caches from free disk space | open |
| Figure model caches | app: a quarter of free RAM, at least 512 MB; browser at most 2 GB | machine / code | `src/figures/meshBudget.ts` | the code | rebuilt, evicted | - | fixed in the app (37ce63fc) |
| Vehicle and person hits | app: the core holds them until free RAM is under a reserve; browser at most 3.5 GiB | machine / code | `core/src/hits.rs`; `src/vehicle/mass/client.ts` `TAB_HIT_BYTES` | the code | "full", appends refused | - | fixed in the app (3c5a66e6) |

## Graphics card

| Limit, where it bites | Today | Kind | Where it lives | Measured / derived | Symptom | Idea to raise it, expected gain | Status |
|---|---|---|---|---|---|---|---|
| Card memory a row; both | 12 B a row (x, y, z, team in 8 B; time and lifetime in 4 B), chunks of 8,388,608 rows | code | `core/src/build.rs` `pack_positions`, `pack_times`; `render/types.ts` `CHUNK_ROWS` | the code; `app-cs2-700M-*.json` `gpuBytes` 8.25 GB | - | stream chunks from RAM (rows limited by RAM, not the card); 10 B a row by narrower team/time bits where the load allows | open |
| Card memory in all; app | 700M rows = 8.4 GB of rows plus the heat's buffers, peak 13.5 GB of 16 GB; then switching to bars lost the device ("GPU device lost: Out of memory") | hardware | the viewport's buffers (`viewport/src/renderer.rs`, `renderer/world_heat.rs`) | `app-cs2-700M-*.json` (`errors`) | the native renderer stops, the page's engine takes over | budget the world grid against what is free; an out-of-memory never loses the device (wgpu memory thresholds, error scopes); out-of-core streaming | open |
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

From the [Capacity benchmark](capacity-benchmark.md) (2026-12-13, camera always moving, every row drawn every frame, 60 Hz display). "Next step" is the first load that missed. Where the card was 82 to 99 % busy the card is the limit; which of its passes costs the time is not recorded yet ("pass unknown"), the next benchmark run records it.

| Mode | 60 fps, CS2-sized / open map | 30 fps, CS2-sized / open map | Close zoom 30 fps | What stops it | Idea to raise it | Status |
|---|---|---|---|---|---|---|
| Heat, 3D spots | 100M / 50M | 200M / 200M | 5M / 1M | GPU 99 %, pass unknown (400M: GPU p99 35 ms) | heat pre-summed per cell and time once, so an overview frame costs pixels, not rows | open |
| Heat, 2D map | 100M / 100M | 400M / 200M | 400M / 400M | GPU 99 %, pass unknown (700M: GPU p99 100 ms) | as above; a 2D overview is a world grid | open |
| Team heat | 5M / 1M | 50M / 50M | 2M / 1M | GPU 87 to 99 %, pass unknown | as above, per team channel | open |
| Difference | 50M / 50M by the page's frames; the presents 30 fps at 50M | 200M / below 50M by the presents | 5M / 1M | GPU 82 to 99 %, pass unknown (400M CS2-sized: GPU p99 51 ms, presents p99 57) | as above | open |
| Lines | 5M / 1M | 5M / 10M | 5M / 10M | GPU 82 to 99 %, pass unknown | lines pre-summed into a grid for the overview | open |
| Bars, cloud | 400M / 400M | 400M / 400M | 400M / 400M | RAM (700M: free RAM under 6 GB), then the card's memory on switching to bars | less RAM a row; world grid budgeted against free card memory | open |
| Figure overlay | 20M / 50M (near) | 100M / 200M | 100M / 200M | the page's work per figure, 10 to 15 ms a frame at 1,000 figures (poses, flight data, trails, label layout reads); 400M (CS2-sized): free RAM under 6 GB, the overlay copies the page's rows | figures, trails and labels placed in the viewport from kept tracks; the overlay as row indices, not a copy | open |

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
