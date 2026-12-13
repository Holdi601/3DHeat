---
title: Capacity benchmark
nav_order: 20
---

# Capacity benchmark: how many points in real time

How many recorded points can 3DHeat turn into a live heatmap and still move smoothly? We measured it on one desktop PC, mode by mode, with the camera moving the whole time and every point drawn in every frame. Your numbers scale with your graphics card and your memory.

**Measured on an NVIDIA GeForce RTX 5080 (16 GB) with 64 GB of RAM, in the desktop app:**

| | Points, camera moving, 60 fps | Points, camera moving, 30 fps |
|---|---|---|
| Heat as **bars** (3D columns) or a **cloud** | **400 million** | **400 million** |
| **Heat**, 3D spots or 2D map, the whole map in view | **50 to 100 million** | **200 million**; the 2D map on the CS2-sized map **400 million** |
| **Team heat** and **Difference**, the whole map in view | 1 to 50 million | **50 million** |
| **Lines** (where people went) | 1 to 5 million | 5 to 10 million |

Every limit behind these numbers, where it lives in the code and the idea to raise it: [App limits](app-limits.md).

Ranges cover the two test maps (a small, busy CS2-sized map and a large open map); the tables below have each number with its frame times. Flying in close to a dense spot costs more than the overview, see [Close in](#close-in). Every number is a load of synthetic data anyone can make again with one command ([Run it yourself](#run-it-yourself)).

## The PC it was measured on

| Part | Measured on |
|---|---|
| Graphics card | NVIDIA GeForce RTX 5080, 16 GB (driver 621.24), DirectX 12 |
| Processor | AMD Ryzen 9 9950X3D, 16 cores, 32 threads |
| Memory | 64 GB DDR5 (2 x 32 GB) at 4,800 MT/s |
| System | Windows 11 Pro, build 26300 |
| Screen | 3840 x 2160 at 60 Hz, where the window was; a second screen at 144 Hz |
| Window | 2560 x 1440 (the 3D view 2544 x 1401 pixels, scale 100 %) |
| 3DHeat | the desktop app, release build of commit `78047796` (2026-12-13), native viewport (DirectX 12) |

Other programs were open but idle, and no game ran. They held about 5 GB of the card's memory and about 25 GB of the RAM, so 3DHeat had about 11 GB of graphics memory and 35 to 39 GB of free RAM to work with. A machine with more free memory goes further where memory stopped a mode (below).

## Results: the desktop app

60 fps and 30 fps are judged with the whole map in view (the orbit and the pan, see [What "real time" means](#what-real-time-means-here)); p50 / p99 / max are those frames in milliseconds. "Close zoom" is the third part of each run, flying in close and out again. Loads measured: 1, 2, 5, 10, 20, 50, 100, 200, 400 and 700 million rows on the CS2-sized map; 1, 10, 50, 100, 200, 400 and 700 million on the open map (Team heat, Difference and Lines up to 50 million, the figure overlay up to 10 million).

### CS2-sized map (5,000 x 5,000 units, 100 players)

| Mode | 60 fps, whole map in view (p50 / p99 / max ms) | 30 fps, whole map in view (p50 / p99 / max ms) | Close zoom 60 / 30 fps | Next step |
|---|---|---|---|---|
| Heat, 3D spots | **100M** (16.7 / 18.1 / 19.5); 1M, 2M only after the fix in [Small loads](#small-loads) | **200M** (16.7 / 23.9 / 24.1) | below 1M / 5M | 400M, every row a frame (after the fix below): p99 42.0 ms, GPU busy 99 % |
| Heat, 2D map from above | **100M** (16.7 / 17.8 / 18.8) | **400M**, every row a frame (after the fix below; p99 35.7, max 36.4) | below 1M / 400M (not 10M, 20M) | 700M: p99 78.8 ms, GPU busy 99 %, 25 % of the rows a frame (before the fix) |
| Team heat | **5M** (16.7 / 18.1 / 18.8); 1M only after the fix in [Small loads](#small-loads) | **50M** (16.7 / 19.5 / 19.9) | below 1M / 2M | not measured above 50M |
| Difference | **50M** (16.7 / 18.0 / 24.9), not at 1M, 2M (not measured again after the fix in [Small loads](#small-loads)) | **50M** (16.7 / 18.0 / 24.9) | 1M / 5M | not measured above 50M |
| Lines | **5M** (16.7 / 17.8 / 26.5) | **5M** (16.7 / 17.8 / 26.5) | 5M / 5M | 10M: p99 86.1 ms, GPU busy 82 % |
| Bars (3D columns) | **400M** (16.7 / 18.4 / 19.3) | **400M** (16.7 / 18.4 / 19.3) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Cloud (volume) | **400M** (16.7 / 18.4 / 19.0) | **400M** (16.7 / 18.4 / 19.0) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Figure overlay | **20M** after the fixes below (6.9 / 10.6 / 19.0; before them below 1M) | **20M** after the fixes (before them 2M: 16.7 / 20.2 / 25.3) | 20M / 20M after the fixes (before them below 1M / 10M) | 50M and up not measured again after the fixes (before them 5M: p99 52.5 ms, GPU busy 26 %) |

### Large open map (64 x 64 km, 160 units on the ground and in the air)

| Mode | 60 fps, whole map in view (p50 / p99 / max ms) | 30 fps, whole map in view (p50 / p99 / max ms) | Close zoom 60 / 30 fps | Next step |
|---|---|---|---|---|
| Heat, 3D spots | **50M** (16.7 / 17.9 / 18.1) | **200M** (16.7 / 31.4 / 32.0) | 1M / 1M | 400M, every row a frame: not measured again after the fix below (before it, half the rows a moving frame held 30 fps) |
| Heat, 2D map from above | **100M** (16.7 / 18.8 / 19.4) | **200M** (16.7 / 24.1 / 24.4) | 1M / 400M (not 10M) | 400M, every row a frame: not measured again after the fix below (before it, half the rows a moving frame held 30 fps) |
| Team heat | **1M** (16.7 / 17.8 / 20.1) | **50M** (16.7 / 20.1 / 20.4) | 1M / 1M | not measured above 50M |
| Difference | **50M** (16.7 / 18.0 / 19.2) | **50M** (16.7 / 18.0 / 19.2) | 1M / 1M | not measured above 50M |
| Lines | **1M** (16.7 / 17.6 / 18.4) | **10M** (16.7 / 31.1 / 215.9) | 10M / 10M | 50M: p99 108.8 ms, GPU busy 99 % |
| Bars (3D columns) | **400M** (16.7 / 17.9 / 18.9) | **400M** (16.7 / 17.9 / 18.9) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Cloud (volume) | **400M** (16.7 / 17.7 / 18.6) | **400M** (16.7 / 17.7 / 18.6) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Figure overlay | below 1M (not measured again after the fix below) | **10M** (16.6 / 19.7 / 20.5) | below 1M / 10M | 50M: the page's columns were released while shown: nothing drawn (fixed since, see [Issues found by this benchmark](#issues-found-by-this-benchmark)) |

"Not at 1M, 2M" means smaller loads missed that mark although the larger one held it; see [Small loads](#small-loads), which also has the fix.

## Results: the browser version

The same tool drives the viewer in a browser tab: Chromium (Playwright's build, without a window), a 2544 x 1401 view in a 2560 x 1440 tab, the development server, the CS2-sized map, 1 to 400 million rows. The browser gives no GPU time and no presented frames, so the frame time here is the tab's own (its animation frames, 60 a second) and there is no work-time verdict.

**WebGPU**

| Mode | 60 fps, whole map in view (p50 / p99 / max ms) | 30 fps, whole map in view (p50 / p99 / max ms) | Close zoom 60 / 30 fps | Next step |
|---|---|---|---|---|
| Heat, 3D spots | **100M** (16.7 / 18.5 / 78.6), not at 1M | **200M** (23.0 / 26.4 / 58.7) | below 1M / 1M | 400M: p99 41.2 ms, GPU busy 99 %, 50 % of the rows a frame |
| Heat, 2D map from above | **100M** (16.7 / 17.8 / 20.7) | **200M** (18.9 / 21.7 / 22.4) | 100M (not 10M, 50M) / 200M (not 10M, 50M) | 400M: p99 38.2 ms, GPU busy 99 %, 50 % of the rows a frame |
| Lines | **1M** (16.7 / 18.5 / 25.6) | **10M** (18.3 / 25.2 / 25.9) | 1M / 1M | 50M: p99 84.2 ms, GPU busy 100 % |
| Bars (3D columns) | **200M** (16.7 / 17.2 / 17.4) | **400M** (16.7 / 20.3 / 21.9) | 200M / 400M | not measured above 400M |

**WebGL2** (one size, 10 million rows)

| Mode | 60 fps, whole map in view (p50 / p99 / max ms) | 30 fps, whole map in view (p50 / p99 / max ms) | Close zoom 60 / 30 fps | Next step |
|---|---|---|---|---|
| Heat, 3D spots | below 1M | below 1M | below 1M / below 1M | 10M: p99 54.0 ms, GPU busy 99 % |
| Bars (3D columns) | **10M** (16.7 / 17.1 / 19.4) | **10M** (16.7 / 17.1 / 19.4) | 10M / 10M | not measured above 10M |

- In the browser the heat runs about as far as in the app: the same graphics card does the same work. What differs is loading: the tab parses and holds every row itself (400 million rows in 117 s, the app 19 to 22 s).
- No browser limit was reached up to 400 million rows: the tab held all of them, under its RAM budget (at most 12 GB). The next limits in the browser are that budget and one array of at most 2 GiB, which ends a 4-byte column at 536 million rows ([Memory and budgets](memory-and-budgets.md#in-the-app-and-in-a-browser)); the app has neither.
- Lines in the browser stopped at 50 million with the graphics card full (100 %), and took seconds per frame at 100 to 400 million.
- WebGL2 has no compute shaders: every point is drawn as a sprite of its own ([Heat binning](heat-binning.md)), so the heat missed 30 fps already at 10 million rows (p99 54 ms, GPU busy 99 %, every row drawn). Bars are counted into the world grid once and ran at 60 fps. Use a browser with WebGPU (Chrome, Edge) for large loads.

## What "real time" means here

- **Every point, every frame.** The default: each frame draws every row in view ([Sampling and budgets](sampling-and-budgets.md)); only the heat's resolution adapts. The probe compares, every frame, the rows drawn with the rows in view. In the app that is every row in every frame at any load. The benchmark first found a limit of 268 million rows a moving frame (a fixed table of the renderer; above it a moving frame drew an even sample: half the rows at 400 million, a quarter at 700 million); the app has no such limit since (below). A browser keeps it: there a moving frame draws at most 268 million rows, the picture fills in as soon as the camera stops, and the stats box says so ("Drawn while moving").
- **Bars and cloud** count every row into a grid in the world once (0.2 to 1.1 s at 400 million rows), so moving the camera costs the same at any number of points. Paint (heat on the level's surfaces) is the same grid and was not timed: it needs a level, and its cost is the level's.
- **The camera always moves.** Each mode was timed for 24 seconds: 8 s orbiting the whole map, 8 s panning over it at half the distance, 8 s flying in to 8 % of the framing distance and back out. The camera glides between the parts and never jumps. Where a result sat near a mark, it was run again for 2 minutes (40 s a part); those runs are the ones shown. A still camera costs far less: the view stops redrawing once the picture is complete.
- **60 fps** means fewer than 1 % of frames missed a refresh of the 60 Hz screen: the 99th-percentile frame time (p99) within 2.5 ms of 16.7 ms. **30 fps** is the same within 2.5 ms of 33.3 ms. The frame time is what reaches the screen: the larger of the page's frame time and the native viewport's time between two pictures it presented.
- **Work time** is the same test on the time spent on a frame, free of the screen's pacing: the viewport's GPU time and the engine's CPU time (p99, the larger). It is in the raw results; it is stricter than the frame time, as the GPU time of a single slow frame counts in full. The engine's CPU work stayed at or under 2 ms a frame in every app run, so wherever a heat mode missed a mark it was the GPU time.
- **The figure overlay** (replay) draws no heat: it is a mode of its own ([Heat modes](heat-modes.md)), timed with the timeline playing. Its cost follows the units on screen (100 or 160 here), not the rows.

## Close in

Flying in until a few players fill the view makes each point cover many more pixels. The heat then becomes fill-bound: the GPU, not the number of points, decides. Heat in 3D held 30 fps close in up to 5 million points on the CS2-sized map and 1 million on the open map. The 2D map held 30 fps close in at 400 million on both maps, though it missed it at 10 and 20 million on the way. Bars and cloud held 60 fps close in at every size. The overview, where a heatmap is usually read, holds 10 to 100 times more.

## Small loads

On the CS2-sized map, loads of 1 and 2 million points showed late frames (p99 23 to 29 ms) while panning at half the distance, where 10 and 100 million did not (p99 18 ms); the orbit was fine at every size. The cause was on the card: in the pan the viewport's GPU time (p99) was 21 to 27 ms at 1 and 2 million rows and 9 to 13 ms at 10 and 100 million.

**Found and fixed.** The heat picks its resolution by the GPU time it costs ([Heat binning](heat-binning.md)). At small loads the cheaper resolution cost so little that it stepped back up to the finer one, where sprites of the pan's size made the merge pass about seven times dearer (3 to 23 ms), and had to step down again: a late frame every time. It now remembers what each resolution cost for sprites of about this size and does not step back into one that was over the budget a moment ago. After the fix, in the pan at 1 million rows: viewport GPU p99 4.5 ms (heat 3D), 3.7 ms (2D map), 5.4 ms (Team heat), and 5.7 ms at 2 million (were 20.7 to 22.7 and 26.8 ms); presents in the pan p99 9 to 11 ms, none later than 18 ms. (These runs had the window's display at more than 60 Hz, so compare the GPU times.)

## The data

Synthetic and reproducible (a fixed seed), so anyone can run it and no recording of a real match is involved:

- **CS2-sized map**: 100 players (10 matches of 10, two sides) walking between 28 places on a 5,000 x 5,000-unit map with three floors, 16 samples a second, some standing still a while: hot spots and lanes as on a real map.
- **Large open map**: 160 units on a 64 x 64 km map, 60 % on the ground (12 m/s over hills), 40 % in the air (230 m/s, 800 to 7,000 m), 10 samples a second.

A load under 10 million rows is one file; larger loads are files of 10 million rows each, the first repeated (the same rows again), so a billion rows take one file of disk.

## Run it yourself

Build the app (`npm run build`, then in `native/` `cargo build --release -p heat3d-app --features custom-protocol`), close games and heavy programs, then:

```
node tools/probe-capacity.mjs --dir <folder for the data> --out <results folder> --map cs2 --rows 1,10,100,400 --seconds 24
node tools/probe-capacity.mjs --dir <folder> --out <results> --map open --rows 1,10,100 --modes heat3d,bars --seconds 120
node tools/probe-capacity.mjs --dir <folder> --out <results> --target webgpu --rows 1,10
```

The first writes the data, then starts the app once per load (its window shown without taking the focus, with its own empty profile), loads the files as you would pick them, and times each mode. The third does the same in a browser tab on the development server (`npm run dev`, at http://127.0.0.1:5273/; `--url` for another). Results: one JSON file per load and one line per mode in `capacity.csv`. A run stops by itself when a game starts, and stops a load when free memory falls under 6 GB (`--min-free-gb`).

## What stopped each mode

- **Heat (3D and 2D), Team heat, Difference, Lines:** the graphics card. At the next step it was busy 82 to 99 % of the time and the heat's GPU time passed the frame. Team heat costs a quarter to a third more than plain heat, Difference about the same; Lines draw a segment per pair of samples and cost the most.
- **Heat above 268 million rows:** a moving frame carried at most 268,435,456 rows (65,536 blocks of 4,096, a fixed table of the renderer), so it drew an even share of the rows; at 700 million rows the heat's frames took 80 to 600 ms (p99), the card busy 99 %. Since the fix the app's table grows with the load: at 400 million rows every row is drawn in every frame (viewport GPU p50 / p99 36.0 / 51.5 ms for heat in 3D, 27.4 / 36.3 ms for the 2D map), so the card alone decides.
- **Bars and cloud:** memory. At 700 million rows the app held about 29 GB and building the grid would have taken the machine under 6 GB free, so the probe stopped it. A load of a billion rows stopped the same way while loading. With the RAM other programs held here free, the next step up would have room.
- **Graphics memory:** each row takes 12 bytes on the card. Of the 11 GB the card had free, 9.5 GB were for rows (the rest kept for the heat and other programs): room for about 790 million rows. At 700 million the app's page kept every 5th row for its own work, while the core and the card held all of them ([Memory and budgets](memory-and-budgets.md#in-the-app-and-in-a-browser)).
- **Figure overlay:** up to 10 million rows its late frames came with the card 8 to 26 % busy and the engine under 1 ms: the time went to the page's own work for the figures, not to the hardware's limits. A profile showed where: each label's words were made again every frame, so the viewport's label layer read the label's look again every frame, and labels covered by another were thrown away and made afresh each time they came back. Since the fix words change at most every sixth frame (the selected and followed ones every frame) and a covered label is hidden and kept. On the CS2-sized map the overlay then held 60 fps with 1, 5 and 20 million rows (presents p99 10.3 to 11.4 ms; before, 21 ms at 1 million and 52.5 ms at 5 million), the card 11 to 12 % busy. (These runs had the window's display at more than 60 Hz.) Part of the old cost was the probe's own: with DevTools' network events on, every frame the page sent the viewport (up to 1.1 MB with the figures) was copied to the probe as well, and at 20 million rows the browser dropped the probe's connection. The probe now leaves network events off; the app itself never had them.

## Issues found by this benchmark

Fixed since (2026-12-13):

- **The figure overlay on 20 million rows or more emptied the view.** The overlay stands in for the loaded rows, and the app took that as the load no longer being shown and gave its columns back. It now keeps them while anything made from the load is shown. At 200 and 400 million the overlay failed with an error instead (a list of row numbers too long for the page); it is now built in slices. At 20 million the overlay is ready in 2.7 s and holds 60 fps, and heat in 3D after it draws every row; at 200 million it is ready after 48 s.
- **Above 268 million rows a moving frame drew a sample**, by the size of the renderer's block table. The app's table now grows with the load; a browser keeps the limit and says so.
- **Small loads late while moving** ([Small loads](#small-loads)).
- **The figure overlay missed 60 fps at 1 million rows** with the card mostly idle (see [What stopped each mode](#what-stopped-each-mode)).

Still open:

- **Building the figure overlay blocks the page on very large loads**: about 2 s per 20 million rows in the page, 48 s until it was ready at 200 million.
