---
title: Capacity benchmark
nav_order: 20
---

# Capacity benchmark: how many points in real time

How many recorded points can 3DHeat turn into a live heatmap and still move smoothly? We measured it on one desktop PC, mode by mode, with the camera moving the whole time and every point drawn in every frame. Your numbers scale with your graphics card and your memory.

**Measured on an NVIDIA GeForce RTX 5080 (16 GB) with 64 GB of RAM, in the desktop app:**

| | Points, camera moving, 60 fps | Points, camera moving, 30 fps |
|---|---|---|
| Heat as **bars** (3D columns) or a **cloud** | **500 million** (CS2-sized map; 400 million on the open map, the largest measured there) | **600 million** |
| **Heat**, 3D spots or 2D map, the whole map in view | **400 million** (both maps; 3D spots on the CS2-sized map **600 million**; the 2D map missed at 200 million in the same run by its fold pass in the pan) | **600 million** (3D spots; the others measured to 400 million) |
| **Team heat** and **Difference**, the whole map in view | **400 million** (both maps, the largest measured) | **400 million** |
| **Lines** (where people went) | 1 to 5 million (on 2026-12-14 the build of that night lost the graphics device at 5 million: open, [below](#the-largest-loads-2026-12-14)) | 5 to 10 million |

The 400 to 600 million figures are from the night of 2026-12-14, judged by what the screen showed, with two background jobs paused and 29 to 31 GB of RAM free ([The largest loads](#the-largest-loads-2026-12-14)); past 600 million rows the RAM, not the graphics card, ends it. Close in to a dense spot the heat is drawn from the rows and costs more ([Close in](#close-in)).

Every limit behind these numbers, where it lives in the code and the idea to raise it: [App limits](app-limits.md).

**Checked on the frames shown.** In the app the picture on screen is the native viewport's: a mark counts only when its presents (the pictures it put on screen) and its GPU time hold it, never the page's frames alone. Since 2026-12-14 the app reads what the screen itself showed (DirectX 12: the system's count of the refresh each picture was shown at) and the benchmark judges by that; see [What the screen showed](#what-the-screen-showed). Every 60 fps figure in the table above holds that way, with the whole map in view (orbit and pan; presents p99 / viewport GPU p99, ms): bars 400M 18.4 / 1.7 (open map 17.9 / 1.0), cloud 400M 18.4 / 2.4, heat in 3D 100M 17.9 / 14.6 (open map 50M 17.9 / 17.1), the 2D map 100M 18.0 / 11.8 (open map 18.8 / 14.3), Difference 50M 18.0 / 14.9, Team heat 5M 18.1 / 15.5 (open map 1M 17.8 / 14.7), Lines 5M 17.8 / 11.2 (open map 1M 17.6 / 1.1). The whole-run presents in the raw results are higher (31 to 33 ms for heat at 50M) because they include the close zoom, which is judged on its own. In the browser the page's frames are the frames shown. Runs later the same day on a busier PC, with someone at it, missed these marks with 3 to 5 % of frames one refresh late even where the card's work was 1 to 2 ms ([What limits each number](#what-limits-each-number)); the cause is open, and the probe now judges every mark on the presents and the GPU time.

Ranges cover the two test maps (a small, busy CS2-sized map and a large open map); the tables below have each number with its frame times. Flying in close to a dense spot costs more than the overview, see [Close in](#close-in). Every number is a load of synthetic data anyone can make again with one command ([Run it yourself](#run-it-yourself)).

## The PC it was measured on

| Part | Measured on |
|---|---|
| Graphics card | NVIDIA GeForce RTX 5080, 16 GB (driver 621.24), DirectX 12 |
| Processor | AMD Ryzen 9 9950X3D, 16 cores, 32 threads |
| Memory | 64 GB DDR5 (2 x 32 GB) at 4,800 MT/s |
| System | Windows 11 Pro, build 26300 |
| Screen | 3840 x 2160 at 60 Hz, where the window was; a second screen at 144 Hz (some of the morning's runs had the window on it, as noted) |
| Window | 2560 x 1440 (the 3D view 2544 x 1401 pixels, scale 100 %) |
| 3DHeat | the desktop app, release build of commit `78047796` (2026-12-13), native viewport (DirectX 12) |

Other programs were open but idle, and no game ran. They held about 5 GB of the card's memory and about 25 GB of the RAM, so 3DHeat had about 11 GB of graphics memory and 35 to 39 GB of free RAM to work with. A machine with more free memory goes further where memory stopped a mode (below).

## Results: the desktop app

60 fps and 30 fps are judged with the whole map in view (the orbit and the pan, see [What "real time" means](#what-real-time-means-here)); p50 / p99 / max are those frames in milliseconds. "Close zoom" is the third part of each run, flying in close and out again. Loads measured: 1, 2, 5, 10, 20, 50, 100, 200, 400 and 700 million rows on the CS2-sized map; 1, 10, 50, 100, 200, 400 and 700 million on the open map (Team heat and Lines up to 50 million). Difference and the figure overlay were measured again from 50 million rows up after the fixes of the afternoon, and the open map at 400 million ([Measured again](#measured-again-after-the-fixes)).

### CS2-sized map (5,000 x 5,000 units, 100 players)

| Mode | 60 fps, whole map in view (p50 / p99 / max ms) | 30 fps, whole map in view (p50 / p99 / max ms) | Close zoom 60 / 30 fps | Next step |
|---|---|---|---|---|
| Heat, 3D spots | **100M** (16.7 / 18.1 / 19.5); 1M, 2M only after the fix in [Small loads](#small-loads) | **200M** (16.7 / 23.9 / 24.1) | below 1M / 5M | 400M, every row a frame (after the fix below): p99 42.0 ms, GPU busy 99 % |
| Heat, 2D map from above | **100M** (16.7 / 17.8 / 18.8) | **400M**, every row a frame (after the fix below; p99 35.7, max 36.4) | below 1M / 400M (not 10M, 20M) | 700M: p99 78.8 ms, GPU busy 99 %, 25 % of the rows a frame (before the fix) |
| Team heat | **5M** (16.7 / 18.1 / 18.8); 1M only after the fix in [Small loads](#small-loads) | **50M** (16.7 / 19.5 / 19.9) | below 1M / 2M | not measured above 50M |
| Difference | **50M** by the page's frames (16.7 / 18.0 / 24.9), not at 1M, 2M (not measured again after the fix in [Small loads](#small-loads)); the viewport's presents p99 33 to 35 ms, see [Measured again](#measured-again-after-the-fixes) | **200M** (16.7 / 33.5 / 41.5; presents p99 35.5) | 1M / 5M | 400M: viewport GPU p99 50.7 ms, presents p99 57.2, GPU busy 99 % |
| Lines | **5M** (16.7 / 17.8 / 26.5) | **5M** (16.7 / 17.8 / 26.5) | 5M / 5M | 10M: p99 86.1 ms, GPU busy 82 % |
| Bars (3D columns) | **400M** (16.7 / 18.4 / 19.3) | **400M** (16.7 / 18.4 / 19.3) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Cloud (volume) | **400M** (16.7 / 18.4 / 19.0) | **400M** (16.7 / 18.4 / 19.0) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Figure overlay | **20M** (16.7 / 18.0 / 22.8 on the 60 Hz screen; presents p99 18.8; before the fixes below 1M) | **100M** (16.7 / 35.5 / 43.6; presents p99 33.6) | 20M / 100M | 200M: p99 37.0 ms, presents p99 45.3, GPU busy 10 %: the page's own work for 2,000 figures; 400M: stopped, free memory under 6 GB |

### Large open map (64 x 64 km, 160 units on the ground and in the air)

| Mode | 60 fps, whole map in view (p50 / p99 / max ms) | 30 fps, whole map in view (p50 / p99 / max ms) | Close zoom 60 / 30 fps | Next step |
|---|---|---|---|---|
| Heat, 3D spots | **50M** (16.7 / 17.9 / 18.1) | **200M** (16.7 / 31.4 / 32.0) | 1M / 1M | 400M, every row a frame (after the fix below): viewport GPU p50 / p99 52.5 / 73.6 ms, presents p99 90.5, GPU busy 99 % |
| Heat, 2D map from above | **100M** (16.7 / 18.8 / 19.4) | **200M** (16.7 / 24.1 / 24.4) | 1M / 400M (not 10M) | 400M, every row a frame (after the fix below): viewport GPU p50 / p99 37.6 / 47.5 ms, presents p99 50.0, GPU busy 99 % |
| Team heat | **1M** (16.7 / 17.8 / 20.1) | **50M** (16.7 / 20.1 / 20.4) | 1M / 1M | not measured above 50M |
| Difference | **50M** by the page's frames (16.7 / 18.0 / 19.2); the viewport's presents p99 39 to 40 ms, see [Measured again](#measured-again-after-the-fixes) | below 50M on the screen: at 50M presents p99 39.8 (viewport GPU p99 43.5) | 1M / 1M | 100M: presents p99 39.5, 200M: 57.9, GPU busy 99 % |
| Lines | **1M** (16.7 / 17.6 / 18.4) | **10M** (16.7 / 31.1 / 215.9) | 10M / 10M | 50M: p99 108.8 ms, GPU busy 99 % |
| Bars (3D columns) | **400M** (16.7 / 17.9 / 18.9) | **400M** (16.7 / 17.9 / 18.9) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Cloud (volume) | **400M** (16.7 / 17.7 / 18.6) | **400M** (16.7 / 17.7 / 18.6) | 400M / 400M | 700M: stopped, free memory under 6 GB |
| Figure overlay | below 1M (not measured again below 50M); 50M near it (16.6 / 19.8 / 29.1, presents p99 21.6) | **200M** (16.6 / 35.5 / 417.1; presents p99 33.1, one hitch) | 50M / 200M | 400M not measured (the CS2-sized map's overlay at 400M stopped at 6 GB free) |

"Not at 1M, 2M" means smaller loads missed that mark although the larger one held it; see [Small loads](#small-loads), which also has the fix.

## Measured again after the fixes

Later on 2026-12-13, after the fixes in [Issues found by this benchmark](#issues-found-by-this-benchmark), with the app's window on the 3840 x 2160 screen at 60 Hz. The probe now notes the refresh rate of the screen the window is on and judges the frames by it. On a 60 Hz screen a frame that misses one refresh takes 33 ms, so a mode that holds 30 fps shows a p99 near 33 ms.

**Difference.** The viewport's GPU time is what it was in the morning: on the CS2-sized map at 50 million rows p99 33.5 ms (35.5 then), on the open map 43.5 ms (45.4 then). Its presents are also unchanged: p99 34.7 and 39.8 ms (33.1 and 39.3 then). The morning's 60 fps at 50 million was the page's frames alone, which then ran ahead of the viewport; the page's frames now keep the viewport's pace and show the same. On the screen, Difference holds 30 fps up to 200 million rows on the CS2-sized map (presents p99 35.5 ms; 400 million: 57.2). On the open map its presents miss 30 fps from 50 million rows (p99 39.5 to 57.9 ms), with the card 82 to 99 % busy.

**Figure overlay.** Each load of 10 million rows or more repeats the first 10 million, and each copy counts as matches of its own: 100 more players on the CS2-sized map, 160 more units on the open map. The overlay of 200 million rows therefore holds 2,000 or 3,200 figures.

| Load | Figures | Built in | Longest task while building | Sent a frame | Frames p50 / p99 / max (ms) | Presents p99 |
|---|---|---|---|---|---|---|
| CS2-sized, 20M | 200 | 2.8 s | 63 ms | 26 kB | 16.7 / 18.0 / 22.8 | 18.8 |
| CS2-sized, 50M | 500 | 7.1 s | under 50 ms | 63 kB | 16.7 / 35.5 / 44.9 | 32.5 |
| CS2-sized, 100M | 1,000 | 12.3 s | 78 ms | 124 kB | 16.7 / 35.5 / 43.6 | 33.6 |
| CS2-sized, 200M | 2,000 | 21.1 s | 57 ms | 245 kB | 16.8 / 37.0 / 50.5 | 45.3 |
| Open map, 50M | 800 | 6.9 s | under 50 ms | 99 kB | 16.6 / 19.8 / 29.1 | 21.6 |
| Open map, 100M | 1,600 | 12.5 s | 51 ms | 196 kB | 16.6 / 33.4 / 37.6 | 28.1 |
| Open map, 200M | 3,200 | 22.8 s | 152 ms (before the last fix below) | 11 kB | 16.6 / 35.5 / 417.1 | 33.1 |

Before the fixes the overlay was built in one go: the page did nothing else for about 2 s at 20 million rows and 48 s at 200 million. It is now built a few milliseconds at a time, its rows sorted in a worker, and a status line over the view counts the rows and the sort. With figures on, the page used to send the viewport 807 kB a frame at 20 million rows, 794 kB of it trails made whole every frame; the trails are now kept in the viewport and a frame sends only the figures' places (about 60 bytes a figure) and the trails' new points. At 200 million rows on the open map the figures are placed on the GPU, so a frame carries 11 kB. Its one late frame of 417 ms came from two long tasks a profile showed: the GPU figures counting their chunks over all 200 million rows at once (fixed since; two runs after the fix stopped at 6 GB of free memory, as other programs then held more of the RAM) and 3,200 new labels laid out at once (fixed since, below).

The card stays 8 to 10 % busy with the figures, and the viewport's GPU time stays under 0.5 ms. What limits the overlay is the page's own work per figure: at 1,000 figures 10 to 15 ms a frame, spent on the figures' poses, on their flight data (worked out in slices), on the trails, and on reading the labels' places back from the page's layout. So 60 fps holds to a few hundred figures, 30 fps to about 1,000 to 3,000. The CS2-sized map's overlay at 400 million rows stopped at 6 GB of free memory: the overlay is a second copy of the rows the page holds, and this time other programs held more of the RAM than in the morning (about 27 GB free before the load).

**The labels, in the evening.** The units' labels in the app are now drawn by the viewport from their words: the page no longer makes, lays out and reads back an element per label. Each label's look (its box and glyphs) goes to the viewport once and is kept there; a frame says only where each look goes (20 bytes a label), and a look nobody shows any more is let go. New labels take at most 4 ms of a frame, the rest come in the frames after, and the names' glyphs are drawn in the page's idle time beforehand. Measured with the probe's `--per-file` loads (many small matches, so 1,000 figures come from a million rows; `--labels` turns the labels on as the timed motion starts), the same app with the page before and after the change, in turn, on the 60 Hz screen, the RTX 5080 (a busy PC: 14 to 17 GB free, other agents' programs running):

| Load | Figures | Labels sent a frame | Whole frame sent | The page's own work a frame (CPU profile) | Frames p99 / max (ms) | Presents p99 / max |
|---|---|---|---|---|---|---|
| CS2-sized, one match of 1M | 100 | 95.3 kB, after 4.9 kB | 110 kB, after 20 kB | | 34.7 / 36.6, after 35.8 / 39.5 | 26.4 / 56.0, after 35.3 / 80.9 |
| 10 files of 100,000 | 1,000 | 226 to 233 kB, after 6.6 to 6.9 kB | 322 kB, after 103 kB | 9.0 to 10.8 ms, after 6.6 to 6.8 | 22.8 to 25.4 / 37.8 to 50.7, after 35.5 / 36.7 to 37.3 | 22.9 to 24.6 / 38.1 to 39.3, after 33.2 to 33.8 / 37.5 to 37.6 |
| 20 files of 100,000 | 2,000 | 231 kB, after 4.9 kB | 390 kB, after 163 kB | 14.0 ms, after 12.1 | 35.4 / 48.1, after 21.0 / 31.3 | 32.5 / 39.1, after 22.0 / 31.6 |
| 30 files of 100,000 | 3,000 (on the GPU, no labels) | none | 1.3 kB | about 1 ms | 18.1 / 44.2, after 33.5 / 37.1 | 21.4 / 41.6, after 26.7 / 40.5 |

The label layer's own time fell from 4.1 to 1.1 s over a 28 s profile at 1,000 figures, and no long task came with the labels any more (before: up to 76 ms when they first showed). The frames' p99 moved by a refresh either way from run to run on this PC: the 3,000-figure runs, whose page code is the same before and after, show the same spread, and the late frames after the change came with the page idle (a profile: 75 frames of 33 to 35 ms, about 5 ms of work in each), so they were the display's pacing, not the page's work. What the page still spends at 1,000 to 2,000 figures (6.6 and 12.1 ms a frame) is the figures themselves on the CPU path: the trails kept for each unit, the motion model, the figures' instances and the labels' placing (about 1.9, 1.7, 1.8 and 1.9 ms at 2,000). From 3,000 figures the GPU places them and the page's work is about 1 ms, but no unit there has a label. A load of 100 million rows (1,000 figures) did not start: with 16.9 GB free before it, the load and its overlay took the machine under the 6 GB guard (118 bytes a row).

**Figures and labels from 1,000 to 10,000 figures (2026-12-14, at night).** From 1,000 figures the GPU now places the overlay's figures (it did from 3,000), and every unit has its label at any number of figures (from 3,000 none had one). The page places each unit on the CPU for its label alone: the labels drawn last frame exactly where the GPU puts their figures, the others in turn (600 a frame, each at least every 8 frames) and carried along their motion in between, with nothing read back from the GPU. Words new to a frame are at most 150; the rest come in the frames after. The overlay no longer builds the CPU path's motion model when the GPU places its figures. Measured the same way as above (`--per-file 100000 --labels`, 60 Hz screen, RTX 5080, a busy PC), the page's work a frame from a CPU profile of the whole run:

| Figures | Before: path, page's work a frame, frames p99 / presents p99 (ms), labels | After: page's work a frame, frames p99 / presents p99 (ms), labels | Units placed on the CPU for the labels, p50 / p99 (ms) |
|---|---|---|---|
| 1,000 | CPU, 8.2 ms, 20.6 / 22.7, 80 | 4.1 ms, 19.4 / 20.7, 76 | 1,000 units, 0.2 / 0.5 |
| 2,000 | CPU, 12.8 ms, 27.5 / 27.2, 85 | 4.6 ms, 19.5 / 20.7, 78 | 2,000 units, 0.3 / 0.8 |
| 3,000 | GPU, 3.0 ms, 17.9 / 18.6, none | 6.0 ms, 19.6 / 20.9, 79 | 3,000 units, 0.5 / 1.2 |
| 10,000 | not measured | 10.4 ms, 23.1 / 24.6, 88 | 10,000 units, 0.9 / 2.4 |

Without labels the page's work at 2,000 figures is 2.0 ms a frame (presents p99 18.7). The CPU path, kept for smaller overlays and for the probe's `--gpu-tracks off`, is 6.9 ms at 1,000 figures and 8.4 ms at 2,000 after the same night's changes to the labels' placing (a sort of packed numbers, each unit's rule kept, no map of every unit made a frame). What the page still spends at 2,000 figures: the labels' placing 1.1 ms, the label layer 0.8 ms, the engine's frame 0.7 ms (the units placed on the CPU 0.2), the browser's own work 1.3 ms. At 10,000 the labels' placing is most of it (about 5 ms: every unit on screen sorted and tried against the labels placed). The label layer also stopped two costs: it read the canvas's place from the page's layout each frame (a forced layout whenever React had just changed the page; now kept by a resize observer), and a label covered every other frame lost its entry each time, so each look it moved on from stayed in the viewport for ten seconds (7,500 to 9,900 looks kept for 80 labels). Where the GPU places the figures the labels drawn also changed hands every few frames, each with its words made again (31 looks made a frame at 2,000 figures, 8 on the CPU path): a unit's place worked out afresh moved it a little, and the labels claim their room nearest first. A label drawn last frame now claims its room as if it were a fifth nearer: at 2,000 figures 7.8 looks made a frame, 5.5 kB of labels a frame instead of 17, about 390 looks kept. The page's work moved by a millisecond from run to run that night: at 2,000 figures 4.6 to 5.7 ms in three runs, the CPU path 8.4 to 11.7 ms in the same runs.

The overlay's memory on the page, from `src/match/overlayMemory.perf.test.ts` (5 million rows): 50.6 bytes a row where the GPU places the figures (its own columns, the persons, the GPU's track keys 16.5), 65.0 on the CPU path (with the motion model), and 81.6 on the GPU path before, which built the motion model as well. So an overlay of 1,000 to 2,999 figures now takes 50.6 bytes a row instead of 65.0, and a larger one 50.6 instead of 81.6. Since then the core builds the overlay from 1,000 figures (below).

### The overlay built in the core (2026-12-14)

From 1,000 figures, where the GPU places them from the core's keys over every row, the core now builds the overlay and holds its rows: the page sends it the overlay's rows as it reads them, as it does a load's blocks (through memory shared with the core, two pieces taken in turns), and the core sorts them. The page keeps a tenth of the rows (at least a million): each unit's rows as its keys keep them, at the narrowest tolerance that fits (20 m at 20M rows and at 10,000 figures), and every event row, for the labels, picks and cards. Under 1,000 figures the page builds it as before, since its motion model draws the figures from every row. Measured with `probe-capacity.mjs --modes figures` on the CS2-sized map, 144 Hz screen, RTX 5080, a busy PC (other agents' builds ran); "before" is the same build with `--overlay-core off`, the page path:

| Load (figures) | Page bytes a row, before / after | Page's peak in the build over the loaded state, bytes a row | Ready, before / after | Presents p99 / max, before / after |
|---|---|---|---|---|
| 20M (200, `--gpu-tracks on`) | 46.5 / 3.1 | 93 / 35 (core and card +52) | 2.8 / 2.4 s | 8.6 / 17.2 and 8.5 / 11.7 ms |
| 50M (500, `--gpu-tracks on`) | not measured (the viewport lost its device) / 3.1 | - / 18 (core and card +47) | - / 7.0 s | - and 8.9 / 21.8 ms |
| 1M in 10 matches (1,000, labels) | 46.7 / 44.7 (a million rows or fewer are kept whole) | - | 0.5 / 0.4 s | 9.2 / 12.2 and 9.7 / 12.0 ms |
| 3M in 30 matches (3,000, labels) | 46.6 / 10.4 | - | 0.6 / 0.5 s | 10.1 / 16.7 and 10.2 / 16.3 ms |
| 10M in 100 matches (10,000, labels) | 46.6 / 3.3 | - | 1.4 / 1.4 s | 18.3 / 26.4 and 19.0 / 27.4 ms |

Page bytes a row are the overlay's arrays on the page (its columns and the GPU's track store) per overlay row. After the build the page's private memory stayed 7.0 bytes a row over the loaded state at 20M and 7.6 at 50M (before: 63.6 at 20M). The core holds the overlay's rows (about 28 bytes a row) and the card its keys, so the app as a whole takes about 50 bytes a row for an overlay instead of about 77. Presents moved within a refresh from run to run on this PC (the 144 Hz screen's refresh is 6.9 ms). At 200M (2,000 figures) the core's build was ready in 43 s with 2.0 bytes a row on the page, in a run before the two speed-ups below (the build peaked at 37 bytes a row in the app and 14 on the page); two runs after them stopped at the 6 GB free-memory guard while loading, other programs then holding more of the RAM. The first version sent one part at a time, each in memory shared afresh: every answer from the core waits for the page's current task, so the build spent most of its time waiting (5.5 s at 20M, 16.5 s at 50M); the parts now go in turns while the core reads the last.

In the large loads' runs (20M to 200M with `--gpu-tracks on`) the viewport reported its GPU device lost during the figures run in both versions, so their presents are missing in some runs; the per-file runs (1,000 to 10,000 figures) never showed it.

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
- **60 fps** means fewer than 1 % of frames missed a refresh of the 60 Hz screen: the 99th-percentile frame time (p99) within 2.5 ms of 16.7 ms. **30 fps** is the same within 2.5 ms of 33.3 ms. The frame time is what reaches the screen: in the app with DirectX 12 the time between two pictures the screen showed (since 2026-12-14, [What the screen showed](#what-the-screen-showed)); otherwise the larger of the page's frame time and the native viewport's time between two pictures it presented.
- **Work time** is the same test on the time spent on a frame, free of the screen's pacing: the viewport's GPU time and the engine's CPU time (p99, the larger). It is in the raw results; it is stricter than the frame time, as the GPU time of a single slow frame counts in full. The engine's CPU work stayed at or under 2 ms a frame in every app run, so wherever a heat mode missed a mark it was the GPU time.
- **The figure overlay** (replay) draws no heat: it is a mode of its own ([Heat modes](heat-modes.md)), timed with the timeline playing. Its cost follows the units on screen, not the rows: 100 or 160 up to 10 million rows; larger loads repeat them as matches of their own, so 200 million rows overlay 2,000 or 3,200 ([Measured again](#measured-again-after-the-fixes)).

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

For the figure overlay, `--per-file 100000` loads many small matches (1,000 figures from a million rows), `--labels` turns the units' labels on and `--gpu-tracks on|off` makes the GPU or the CPU place the figures whatever their number. Add `--bisect 60` to load sizes between the last that held 60 fps and the first that missed, until they are within 15 % (`--bisect-rounds`, default 3). Each run also writes `limiters.md` and `limiters.json` (what limited each mode, bytes a row). The pass times need nothing extra: the probe starts the app with `HEAT3D_VIEWPORT_PROFILE=1` (`--no-passes` to leave it off).

The first writes the data, then starts the app once per load (its window shown without taking the focus, with its own empty profile), loads the files as you would pick them, and times each mode. The third does the same in a browser tab on the development server (`npm run dev`, at http://127.0.0.1:5273/; `--url` for another). Results: one JSON file per load and one line per mode in `capacity.csv`. A run stops by itself when a game starts, and stops a load when free memory falls under 6 GB (`--min-free-gb`). Frames are judged by the refresh rate of the primary screen, where the app's window is put (`--refresh` to set it). A load in which the app lost its graphics device, or any frame's GPU work, any one pass or any submit took over 250 ms (`--max-frame-ms`), is printed as `HANG` and the run exits with 6: a pass that long is a freeze on screen, and past about 2 s Windows resets the card.

## What limits each number

Since 2026-12-13 (commit `5cdbeeac`) the benchmark names the limit itself, for each mode and load: it records the GPU time of each of the native viewport's passes, the card's memory by buffer, the RAM the load took, and writes `limiters.md` with the largest load that held each mark and what stopped the next one. The kinds: **gpu:pass** (the card, and which of its passes), **vram** (the card's memory full), **ram** (the probe's stop at 6 GB free), **cpu**, **page** (the page's frames late), **present** (frames late although the GPU and CPU work fit the frame: pacing). With `--bisect 60` (or `30`) it also loads sizes between the last load that held and the first that missed, to find the true maximum.

Re-measured in the afternoon of 2026-12-13 on the CS2-sized map (same PC, 60 Hz; the PC was busier than for the tables above: 25 GB of RAM and about 10 GB of card memory free, and someone at the PC). Pass times are p50 / p99 in ms, in the part of the camera path where the GPU worked hardest:

| Mode | Load | Limit | Pass times |
|---|---|---|---|
| Heat, 3D spots | 100M (60 fps missed by a little) | gpu:bin | GPU p99 14.8 ms of 16.7; bin 10.4 / 11.3, fold 2.8 / 3.8 |
| Heat, 3D spots | 300M (held 30 fps), 400M (missed 30 fps) | gpu:bin | 300M bin 27.9 / 29.2; 400M bin 36.5 / 37.7 |
| Heat, 3D spots, close zoom | 100M | gpu:fold, now present | fold 2.7 / 28.5: a few frames at a resolution too fine before it steps down; since 2026-12-14 fold 1.6 / 7.4, GPU p99 9.8 |
| Heat, 2D map | 300M, 400M (held 30 fps) | gpu:bin | 300M bin 23.0 / 24.0; 400M bin 30.7 / 31.4 |
| Team heat | 100M | gpu:bin (overview), gpu:fold (close zoom) | bin 12.3 / 13.3; close zoom fold 3.2 / 29.9, since 2026-12-14 2.0 / 8.3 |
| Lines | 100M | gpu:splat | splat 77.0 / 100.4 in the pan, 117.9 / 154.5 in close zoom |
| Bars, cloud | 100M to 400M | present | the card's work 1.0 to 2.5 ms, the CPU's under 1 ms, yet 3 to 5 % of frames came one refresh late (p99 20 to 36 ms) in these runs; the tables above held 60 fps at 400M on the quieter PC. These were hand-over times; on the screen bars and cloud at 100M held 60 fps (2026-12-14, [What the screen showed](#what-the-screen-showed)). |
| Bars | 400M, before the heat-list fix below | vram | the card full (13.99 of 16 GB, all programs): worldshow 79 / 113 ms; after the fix 1.1 / 1.8 ms |

**What this says.** In the overview, heat costs the card per row: the bin pass counts every row into the heat's grid, about 0.09 ns a row (11 billion rows a second). Raising the heat numbers further means not touching every row each frame: a grid of rows pre-summed per cell and time, read instead of the rows when the camera is far ([App limits](app-limits.md#frame-time-rows-at-60-and-30-fps-desktop-app)). Bars and the cloud already work that way (1 to 2 ms at any load); memory is their limit.

**Re-measured with the pre-summed heat** (evening of 2026-12-13, commits `14498929` and `1ac3e009`; same PC and map, `--bisect 60`; about 17 to 20 GB of RAM free, other programs running). The overview's heat is now drawn from cells summed once after the load ([Heat binning](heat-binning.md#pre-summed-heat-in-the-desktop-app)), so the card's work no longer grows with the rows. GPU p99 of the whole frame, orbit:

| Mode | 100M | 120M | 150M | Held 60 fps | Before (100M) |
|---|---|---|---|---|---|
| Heat, 3D spots | 6.1 ms (bin 1.1 / 1.3, fold 2.9 / 3.9) | 6.0 ms | 6.2 ms | 150M by the screen ([What the screen showed](#what-the-screen-showed)); first judged "missed by present pacing" at 120M | 14.8 ms (bin 10.4 / 11.3), missed 60 fps |
| Heat, 2D map | 4.3 ms (bin 1.0 / 1.2, fold 2.2 / 2.3) | 4.1 ms | 4.1 ms | 100M; at 120M and 150M fold spikes in the pan (GPU p99 20.5 ms, 2026-12-14) | missed by **present** |
| Team heat | 7.4 ms (bin 1.5 / 2.1, fold 3.5 / 4.7) | - | 7.4 ms | 150M, the largest measured | bin 12.3 / 13.3 ms, GPU p99 18.0 |
| Difference | 6.1 ms (bin 1.2 / 1.4, fold 2.8 / 3.8) | 6.1 ms | 5.9 ms | 150M by the screen; first judged "missed by present" at 120M | GPU 82 to 99 % busy |
| Lines | splat 132 / 184 ms | - | splat 102 / 127 ms | none | splat 77 / 100 ms (not pre-summed: open) |

**Line heat, 2026-12-14** (same PC and map, loads 5M to 100M, lines only). With the segments' cap corners left before any work where a route neither starts nor ends, the segments' pass was 17.7 / 23.5 ms at 10M, 67.6 / 100.3 at 50M and 135.5 / 193.0 at 100M in the pan (p50 / p99; before 17.8 / 23.4, 74.5 / 84.4 and 103.4 / 137.1): no gain beyond the spread between runs, and Lines still hold 60 fps at none of these loads (30 fps at 10M). With the line sums turned on (`HEAT3D_LINE_PRESUM=auto`, [pre-summed line heat](heat-binning.md#pre-summed-line-heat-in-the-desktop-app)) the frames drawn from them cost bin 1.7 / 3.5 and fold 3.7 / 20.9 ms with 0.4 ms left for segments at 50M, but their build took steps of up to 0.6 s (50M) and 0.9 s (100M) of the card's time and 7 to 17 s in all, and at 10M and 100M the default line width wanted finer cells than the sums had, so they stay off by default.

The sums took 607 MB of card memory at each of these loads: 8.0 million cells in 9 levels (4.2 million at the finest), 16 time leaves, 76 bytes a cell. The loads above 10 million rows repeat the same file, so the cells do not grow with them here; with distinct rows they grow until the map's cells are filled, and the budget (1 GB, at most half the card's room) holds them. Close zoom is drawn from the rows as before: fold p99 about 30 ms in a few frames at a resolution too fine, which the sums do not change (fixed the next night, below). Loads of 200M and more were stopped by the probe's free-RAM floor (6 GB) on this run, so the next limits are the pacing and the RAM, not the heat's GPU work.

**Close zoom, re-measured** (night of 2026-12-14; same PC and map, 100M rows, about 25 GB of RAM free). The fold now reads a block of cells as one tap where its rows are wide beside it, and the heat level keeps the nearest rows within the fold's reach ([Heat binning](heat-binning.md#cost)). The close-zoom part of each run, GPU p99 of the whole frame and presents p99 (ms), fold p50 / p99:

| Mode | Before: GPU p99 / presents p99 | Fold before | After: GPU p99 / presents p99 | Fold after |
|---|---|---|---|---|
| Heat, 3D spots | 25.0 / 31.4 | 3.3 / 27.1 | 9.8 / 10.2 | 1.6 / 7.4 |
| Heat, 2D map | 24.5 / 27.3 | 2.8 / 24.2 | 13.3 / 14.1 | 2.6 / 12.8 |
| Team heat | 28.5 / 34.2 | 3.4 / 26.7 | 10.8 / 12.5 | 2.0 / 8.3 |
| Difference | 28.4 / 33.5 | 3.3 / 29.9 | 11.0 / 12.2 | 2.5 / 10.3 |

Close zoom's work now fits a 60 fps frame in every heat mode at 100M (the bin pass, 7 to 11 ms p99 while the rows are drawn close in, and the fold are the largest parts). The presents of the run after were paced faster than the 60 Hz the probe read for the display (frames p50 6.9 ms), so they are not compared; the run before them presented at 60 Hz with p99 about 20 ms, the same pacing as the whole-map runs.

In the browser (WebGPU, same PC, 100M rows), the pre-sums now draw the overview there too: GPU busy 22 to 28 % instead of 63 to 64 % with them off (`?presum=0`), tab frames p99 18.1 to 19.5 ms, 60 fps held for the 2D map, Team heat and Difference, heat in 3D at 30 fps, and close zoom tab frames p99 18.1 to 19.8 ms (before: heat in 3D below 1M at 60 fps close in).

## What the screen showed

Until 2026-12-14 the app's "presents" were the times its render thread handed each picture to Windows. The app's swap chain is a mailbox: the compositor shows the newest picture at each refresh of the screen. A picture handed over a few milliseconds late is therefore still shown at its refresh as long as it comes before it, and the hand-over times spread by a few milliseconds around the page's beat on a busy PC (p99 19 to 21 ms at 60 Hz, the bound being 19.2). That spread was read as late frames: heat at 120 and 150 million rows was marked "missed 60 fps by present pacing" with the card's work at 6 ms of the 16.7.

The viewport now reads, after each present, the system's frame statistics of its swap chain (DirectX 12, `IDXGISwapChain::GetFrameStatistics`: the number of the last picture shown and the refresh it was shown at; `native/crates/viewport/src/shown.rs`). From them the benchmark counts the time between pictures shown, the refreshes that showed no new picture, and the pictures never shown (a newer one came within the same refresh), and judges the app by the screen. Under Vulkan the system gives no such count; there the hand-over times are judged as before.

Measured 2026-12-14 at night, RTX 5080, 60 Hz 4K screen, window 2560 x 1440 shown without focus, CS2-sized map, 30 s of camera motion a mode, DirectX 12 (a busy PC: conversions and extractions running, CPU 47 to 76 % busy, 18 GB RAM free). Whole map in view (orbit and pan), ms:

| Mode | Load | Hand-over p99 / max | Screen p99 / max | Refreshes without a new picture | GPU p99 | 60 fps |
|---|---|---|---|---|---|---|
| Heat, 3D spots | 100M | 20.4 / 39.4 | 18.1 / 18.1 | 2 of 1,052 | 5.4 | held |
| Heat, 3D spots | 120M | 19.5 / 42.7 | 16.7 / 16.7 | 0 of 1,058 | 6.9 | held |
| Heat, 3D spots | 150M | 19.0 / 43.1 | 16.9 / 16.9 | 2 of 996 | 6.0 | held |
| Heat, 2D map | 120M | 22.0 / 39.3 | 19.4 / 20.8 | 2 of 988 | 20.5 | missed: fold spikes in the pan |
| Heat, 2D map | 150M | 20.5 / 38.7 | 17.7 / 33.3 | 6 of 1,032 | 20.6 | missed: fold spikes in the pan |
| Difference | 120M | 19.8 / 41.9 | 16.8 / 16.8 | 2 of 1,107 | 6.1 | held |
| Difference | 150M | 21.1 / 40.0 | 17.6 / 33.3 | 3 of 979 | 5.8 | held |
| Team heat | 120M | 19.6 / 46.2 | 16.8 / 16.8 | 1 of 1,110 | 7.1 | held |
| Team heat | 150M | 20.4 / 43.4 | 16.8 / 33.3 | 3 of 1,127 | 7.1 | held |
| Bars | 100M | 18.9 / 23.4 | 16.7 / 33.3 | 1 of 1,196 | 1.5 | held |
| Cloud | 100M | 18.7 / 21.7 | 16.7 / 33.3 | 2 of 1,200 | 2.5 | held |
| Figure overlay, 1,000 figures with labels | 1M (10 matches) | 24.3 / 137.2 | 19.4 / 33.3 | 6 of 1,197 | 2.1 | missed by a little: the page's work per figure (CPU p99 8.3 ms) |
| Figure overlay, 3,000 figures | 3M (30 matches) | 20.5 / 33.0 | 18.8 / 33.3 | 2 of 1,185 | 3.6 | held |

The hand-over max (about 40 ms) is a single picture handed over two refreshes late; the screen max shows whether that reached the screen. Close zoom is judged apart and still misses 60 fps in every heat mode by the fold's spikes (screen p99 27.8 to 33.3 ms, 17 to 32 refreshes in about 550 without a new picture, GPU p99 21 to 26 ms): the open item in [App limits](app-limits.md#frame-time-rows-at-60-and-30-fps-desktop-app).

The same loads were tried with other settings of the swap chain (hand-over p99 in the view / screen repeats):

| Setting | Heat 3D 150M | Note |
|---|---|---|
| DirectX 12, mailbox, 2 frames queued (the default) | 19.0 / 2 of 996 | |
| Vulkan, mailbox | 20.4 / not counted | 100M 19.4, 120M 20.6; more hand-overs over 19.2 ms at 120M and 150M (28 and 43 against 20 and 9); figures at 1,000: hand-over p99 27.8 against 24.3 |
| DirectX 12, Fifo (a picture each refresh) | 22.1 / 0 of 1,201 | the hand-over waits for the refresh: higher hand-over times, one refresh more latency |
| DirectX 12, mailbox, 1 frame queued | 21.2 / 5 of 1,137 | no better |
| DirectX 12, immediate, each picture held to its beat (`HEAT3D_VIEWPORT_PACE=on`) | 19.5 / 4 of 779 | no better |
| DirectX 12, mailbox, held to its beat | 19.3 / 2 of 909 | no better |
| Render and frame-channel threads raised (multimedia class "Games") | 19.6 (before 21.2) | within the run-to-run spread; not kept |

So DirectX 12 with a mailbox swap chain stays the default, and Vulkan stays the fallback.

**Loading a match.** The long presents while a replay loads were the page, not the viewport: the viewport waited for a frame the page had not sent. With 17 War Thunder matches (4.1M rows) loaded into the app, one task of the page took 330 ms as the load was handed to the store: working out who won each round and match from the rows (170 ms) and lining up the sides (110 ms, done unsliced on that path). Both now run a quarter of a million rows a step between frames before the store takes the load (`deriveOutcomeSliced`, `lineUpSidesSliced`). Longest hand-over while loading, 144 Hz screen, CPU 48 % busy, 30 GB free: 353 to 460 ms before (3 runs), 121 and 128 ms after (2 runs); the longest task of the page now 57 ms. What is left is a frame of about 100 to 120 ms with no script in it (layout or garbage collection) during the load.

**Memory a row**, measured at 300M rows (core columns from the app, card memory from the graphics driver's allocations by buffer):

| Where | Bytes a row | What |
|---|---|---|
| Core (RAM) | 28 | x, y, z, time, lifetime, person (4 B each), team and source file (2 B each); the page reads the same memory, no copy, while it takes every row |
| Card | 12 rows + 2.2 the heat's buffers = 14.2 | was 17.6 at 400M before the heat list was sized by what frames ask (it held 4 B for every row) |
| Loading, extra for a moment | about 2.2 GB in all (decoding 4 files at once) + 100 MB (one chunk on its way to the card) | 50 B a row at 100M rows, falling toward 28 at larger loads |

Past the page's wall (about 536 million rows a column) or its budget the page keeps every few rows in its own arrays: at 400M rows 8.7 B a row more.

## The largest loads (2026-12-14)

Measured on the night of 2026-12-14 with the same PC, CS2-sized map unless named, 24 s of camera motion a mode. The app was a release build of `8bf810d7` with the fixes below (the screen's own numbers, [What the screen showed](#what-the-screen-showed)). Its window was placed off the screens (`--at -3000,0`) so it covered nothing on a PC in use; the compositor then shows it at the primary screen's refresh: 60 Hz until about 07:00, 144 Hz after (the 4K screen was switched off). For the "quiet" runs two background jobs were paused for the hold; a conversion job (3 processes), other agents' builds and tests still ran (CPU 45 to 60 % busy), other programs held about 4.9 GB of the card's memory, and 29 to 31 GB of RAM were free before each load.

Whole map in view (orbit and pan). Screen p99 / max in ms, with the refreshes that showed no new picture; GPU p99 of the viewport in ms:

| Load | Mode | Screen p99 / max | No new picture | GPU p99 | 60 fps | Close zoom |
|---|---|---|---|---|---|---|
| 200M | Heat, 3D spots | 17.0 / 17.0 | 1 of 722 | 7.4 | held | missed 30 (screen p99 32.3, GPU 57.3) |
| 200M | Heat, 2D map | 16.7 / 16.7 | 0 of 856 | 20.1 | missed: **fold** spikes in the pan (GPU) | 30 |
| 200M | Team heat | 17.2 / 17.2 | 2 of 704 | 5.2 | held | 30 |
| 200M | Difference | 17.1 / 17.1 | 2 of 745 | 5.4 | held | 30 |
| 200M | Bars | 17.3 / 17.3 | 3 of 894 | 5.1 | held | 60 |
| 200M | Cloud | 17.8 / 17.8 | 6 of 865 | 2.4 | held | 60 |
| 400M | Heat, 3D spots | 16.7 / 16.7 | 1 of 565 | 7.5 | held | missed 30 (screen p99 42.4, GPU 73.3) |
| 400M | Heat, 2D map | 18.8 / 18.8 | 4 of 893 | 6.0 | held | 30 |
| 400M | Team heat | 17.2 / 17.2 | 3 of 573 | 5.1 | held | missed 30 (GPU 42.1) |
| 400M | Difference | 16.9 / 16.9 | 1 of 717 | 5.3 | held | 30 |
| 400M | Bars | 17.4 / 17.4 | 5 of 777 | 5.0 | held | 60 |
| 400M | Cloud | 18.8 / 25.0 | 4 of 862 | 2.7 | held | 60 |
| 500M | Bars | 16.7 / 16.7 | 0 of 872 | 2.2 | held | 60 |
| 500M | Cloud | 17.9 / 50.0 | 9 of 918 | 2.5 | held | 30 |
| 500M | Heat, 3D spots | - | - | - | stopped: free RAM under 6 GB (the page's copy, below) | - |
| 600M | Bars | 19.4 / 19.4 | 2 of 868 | 2.1 | missed by 0.2 ms (pacing; 30 held) | 60 |
| 600M | Cloud | 20.0 / 22.2 | 7 of 852 | 2.3 | missed by 0.8 ms (pacing; 30 held) | 60 |
| 600M | Heat, 3D spots | 16.7 / 16.7 | 0 of 663 | 7.7 | held | missed 30 (GPU 134.5: **bin** of the rows) |
| 700M | Bars | - | - | - | the device was lost ("Out of memory"): the load fitted (26.6 GB of RAM, every row on the card), building the bars took the RAM free to 2.9 GB | - |

The 600M loads ran with the probe's free-RAM floor lowered to 3 GB (`--min-free-gb 3`). In the overview the heat is drawn from the pre-summed cells at every load here (100 % of the orbit's and the pan's frames), so its GPU time stays at 5 to 8 ms from 200 to 600 million rows. Close in it is drawn from the rows and grows with them: the open item in [App limits](app-limits.md#frame-time-rows-at-60-and-30-fps-desktop-app).

**Earlier the same night, on a busier PC** (other jobs not paused, 15 to 27 GB of RAM free, a build without the screen's numbers, judged by the hand-over times, which overstate late frames): open map 200M, 300M and 400M held 30 fps in every heat mode in the overview (hand-over p99 19.5 to 26.2 ms, GPU p99 4.5 to 10.4 ms) and missed it in close zoom except the 2D map; open map 200M bars 19.3 and cloud 19.7 ms. Lines on the CS2-sized map: 10M held 30 fps (GPU 23.0 ms: **splat**), 50M and 100M missed it (GPU p99 80.9 and 144 to 168 ms, the card 100 % busy); the line pre-sum is another agent's work.

**Open map, 400M, quiet PC** (after the screen switch: 144 Hz, one refresh 6.9 ms). Every mode held 60 fps in the overview: screen p99 7.0 to 7.7 ms with 0.2 to 1.8 % of refreshes showing no new picture, GPU p99 1.0 (bars) to 6.4 ms (Team heat); the page's frames p99 14.9 to 20.7 ms. Close zoom: the 2D map 30 fps (GPU p99 21.2), bars and cloud 60, heat in 3D, Team heat and Difference missed 30 (GPU p99 48 to 79 ms, before the coarse cells). The load took 50 bytes a row of RAM (20 GB).

**Memory, the true ceiling.** RAM sets it, not the card: with about 29 GB free, 600 million rows ran in bars, cloud and heat; 700 million loaded but lost the device in the first mode built after the load.

| Load | RAM the load took (bytes a row) | The page's rows | The app on the card (bytes a row) | Card in use, all programs |
|---|---|---|---|---|
| 200M | 9.2 GB (46) | all, shared with the core | 3.1 GB (15.3) | 9,822 MiB |
| 400M | 16.1 GB (40) | all, shared | 5.5 GB (13.7) | 12,142 MiB |
| 500M | 25.4 GB (51) | every 3rd (166.7M rows in its own arrays, 8.7 B a row) | 6.7 GB (13.3) | 13,020 MiB |
| 600M | 20.6 GB (34) | every 60th (10M) | 7.9 GB (13.1) | 14,109 MiB |
| 700M | 26.6 GB (41), then building the bars took the RAM free under 3 GB and the device was lost | every 70th (10M) | 9.1 GB (13.0) | - |

The card takes 12 bytes a row and about 1.1 GB for the heat's own buffers; with about 4.9 GB held by other programs it has room for about 830 million rows. The core keeps 28 bytes a row in RAM. What decides the rest is the page's copy: the page takes every row while it can share the core's memory, keeps its own copy of every k-th row past that, and sizes the copy by the RAM free when the load starts. At 500M that copy (4.3 GB) left too little for the heat after the bars and the cloud had run; at 600M the page kept 10M rows and the load fitted.

**A full graphics card no longer loses the device; running out of RAM still can.** On 2026-12-13 a load of 700M rows lost the device when switching to bars (the world grid budgeted from the whole card on top of rows that already filled it). Fixed since: the world grid takes at most half of what the rows leave, a buffer the card refuses is left out and said as memory (chunks, the heat's sums, the world grid and every buffer made with its contents), and the load settles with the rows the card took. Forced with `HEAT3D_VRAM_CREATE_PCT=6` (new buffers refused past 6 % of the system's budget for the app) at 100M rows: 25.2M rows on the card, 74.8M left off, every mode ran, the device stayed, frames in time (the heat empty where its buffers were refused). Before the last two fixes the same run waited forever for rows that never came, and the card's refusals were said every frame (382 MB of log in 8 minutes); now each is said once in 10 s. `native/crates/viewport/tests/card_full.rs` checks it on the real card. What is not handled yet is the system's memory running out after the load: at 700M the bars' build took the free RAM under 3 GB and the device was lost ("Out of memory") on a path the app cannot catch (the driver's own allocations). The next step is to count what a mode builds after the load (the world grid and its layers) in the RAM budget and refuse it, with a message, when it does not fit.

**The page's garbage collector with the shared columns.** From about 300M rows shared with the page (about 8.4 GB of the core's columns mapped into it), the page's JavaScript spends 65 to 77 % of its time collecting garbage (CPU profile, heat and bars at 300M). A trace of the collections says why: V8 counts the shared columns in its global memory limit and sets that limit a few megabytes above what is in use after each collection, so the next small allocation starts the next full collection ("approaching global allocation limit": 908 full collections in 19.5 s, about 6 ms each). The page's frames then come 6 to 10 ms late at the 99th percentile (p99 22 to 28 ms at 300M and 400M, 18 ms with the page's own copy of every second row); on the quiet PC the screen still showed a new picture at nearly every refresh, but the page's main thread is mostly busy collecting. Neither `--js-flags=--no-external-memory-accounted-in-global-limit` nor `--max-old-space-size=16384` changed it. `--js-flags=--no-global-gc-scheduling` lowered it to 45 to 58 % with the main thread still never idle. Next: map into the page only the columns and rows it works on (it shares all of them today), or no copy in the page at all.

**Lines and the figure overlay lost the graphics device** in every run after about 05:00: lines at 5M rows (twice; 10M ran), the figure overlay at 20M and 50M. Each time the GPU hung for over 2 s and Windows reset it (the display driver's event 153, three engines at once); the same resets came in other agents' runs at 05:24, 05:31 and 07:00.

**The lines hang, found and fixed (2026-12-14).** A bisect on the CS2-sized map at 5M rows (`--modes lines`, one release build per commit) put it at `14498929` (heat drawn from pre-summed cells): `d7a11032` held, `14498929` and `a968ffa0` lost the device in every run (a submit of 3.36 s). With `HEAT3D_PRESUM=off`, or with the first count one or two steps coarser (`HEAT3D_PRESUM_BITS=10` or `9`), the same build held. 5M rows is the load whose finest count is too full (2.5M cells, more than a quarter of the rows), so its cells were counted again coarser three times, each count a pass over all the rows in the frame's own submit. From `0732ddcc` on the hang no longer came, with no change to the build, so the build was made safe rather than left to chance: each step is timed on the card and the next sized to about 4 ms, the steps go to the card in a submit of their own, and the pass that finds the cells stops searching once the count has failed ([heat binning](heat-binning.md#pre-summed-heat-in-the-desktop-app)). Lines at 5M since: the sums built in 0.5 s, the longest step 3.5 ms, 60 fps (screen p99 20.8 ms at 144 Hz with 389 of 1,729 refreshes repeated in the close zoom, GPU p99 16.5 ms: **splat**). The probe now fails a run with any such hang ([Run it yourself](#run-it-yourself)).

**The figure overlay's hang, found and fixed (2026-12-14).** With `--gpu-tracks on` at 20M rows, 5 of 17 loads still lost the device after the lines fix (50M and 200M ran in the same runs). The removed reason said the viewport's own commands hung (`DXGI_ERROR_DEVICE_HUNG`), with 1.4 of 15.2 GB of the card's budget in use; with `HEAT3D_PRESUM=off` three loads held. The D3D12 breadcrumbs (`HEAT3D_DRED=1`) named the pass: it stopped inside the dispatch that puts each row's cell into the hash ("presum keys"), during the second build of the heat sums. The page sends the load again with the team map when the figures start, so the sums are built twice. That dispatch normally takes 2 to 4 ms on the same rows. Every row in it also took the largest group, lane and value with an atomic on the same three words, and the pass that lists the cells counted each cell with an atomic on one word: millions of atomics on one address in a single dispatch. Each workgroup of 256 rows now takes those in its own memory and adds them once. After: 0 of 11 loads lost the device (the same runs, two batches), and the GPU tests of the sums pass. Why one dispatch in a few ran past 2 s is not proven; the contended atomics were the only per-row work that came out. With the breadcrumbs on it hung less often (1 of 15), as they keep the GPU from overlapping passes.

## What stopped each mode

- **Heat (3D and 2D), Team heat, Difference, Lines:** the graphics card. At the next step it was busy 82 to 99 % of the time and the heat's GPU time passed the frame. Team heat costs a quarter to a third more than plain heat, Difference about the same; Lines draw a segment per pair of samples and cost the most.
- **Heat above 268 million rows:** a moving frame carried at most 268,435,456 rows (65,536 blocks of 4,096, a fixed table of the renderer), so it drew an even share of the rows; at 700 million rows the heat's frames took 80 to 600 ms (p99), the card busy 99 %. Since the fix the app's table grows with the load: at 400 million rows every row is drawn in every frame (viewport GPU p50 / p99 36.0 / 51.5 ms for heat in 3D, 27.4 / 36.3 ms for the 2D map), so the card alone decides.
- **Bars and cloud:** memory. At 700 million rows the app held about 29 GB and building the grid would have taken the machine under 6 GB free, so the probe stopped it. A load of a billion rows stopped the same way while loading. With the RAM other programs held here free, the next step up would have room. On 2026-12-14 with 29 GB free 600 million rows ran; 700 million loaded but the bars' build took the free RAM under 3 GB and the device was lost ([The largest loads](#the-largest-loads-2026-12-14)).
- **Graphics memory:** each row takes 12 bytes on the card. Of the 11 GB the card had free, 9.5 GB were for rows (the rest kept for the heat and other programs): room for about 790 million rows. The heat's row list took 4 bytes more a row on top (1.5 GB at 400 million rows) until 2026-12-13; it is now sized by what the frames ask for (16 MB at these loads). At 700 million the app's page kept every 5th row for its own work, while the core and the card held all of them ([Memory and budgets](memory-and-budgets.md#in-the-app-and-in-a-browser)).
- **Figure overlay:** up to 10 million rows its late frames came with the card 8 to 26 % busy and the engine under 1 ms: the time went to the page's own work for the figures, not to the hardware's limits. A profile showed where: each label's words were made again every frame, so the viewport's label layer read the label's look again every frame, and labels covered by another were thrown away and made afresh each time they came back. Since the fix words change at most every sixth frame (the selected and followed ones every frame) and a covered label is hidden and kept. On the CS2-sized map the overlay then held 60 fps with 1, 5 and 20 million rows (presents p99 10.3 to 11.4 ms; before, 21 ms at 1 million and 52.5 ms at 5 million), the card 11 to 12 % busy. (These runs had the window's display at more than 60 Hz.) Part of the old cost was the probe's own: with DevTools' network events on, every frame the page sent the viewport (up to 1.1 MB with the figures) was copied to the probe as well, and at 20 million rows the browser dropped the probe's connection. The probe now leaves network events off; the app itself never had them. From 50 million rows (500 figures and more) the page's work per figure sets the limit: see [Measured again](#measured-again-after-the-fixes).

## Issues found by this benchmark

Fixed since (2026-12-13 and 2026-12-14):

- **Late frames that were not late on the screen** (2026-12-14). The benchmark judged the app by the times it handed pictures over, whose spread a mailbox swap chain absorbs; heat at 120 and 150 million rows held 60 fps on the screen all along. It now judges by what the screen showed ([What the screen showed](#what-the-screen-showed)).

- **The figure overlay on 20 million rows or more emptied the view.** The overlay stands in for the loaded rows, and the app took that as the load no longer being shown and gave its columns back. It now keeps them while anything made from the load is shown. At 200 and 400 million the overlay failed with an error instead (a list of row numbers too long for the page); it is now built in slices. At 20 million the overlay is ready in 2.7 s and holds 60 fps, and heat in 3D after it draws every row; at 200 million it is ready after 48 s.
- **Above 268 million rows a moving frame drew a sample**, by the size of the renderer's block table. The app's table now grows with the load; a browser keeps the limit and says so.
- **Small loads late while moving** ([Small loads](#small-loads)).
- **The figure overlay missed 60 fps at 1 million rows** with the card mostly idle (see [What stopped each mode](#what-stopped-each-mode)).
- **Labels shown for the first time** cost one long task: their glyphs drawn into the label atlas (up to 95 ms at 1,000 labels), thousands of new labels laid out at once (up to 340 ms at 3,200), and 95 kB of label items sent every frame at 100 labels. The units' labels are now drawn by the viewport from their words, their looks kept there and sent once, new ones a few milliseconds a frame: 4.9 kB a frame at 100 labels, no long task ([Measured again](#measured-again-after-the-fixes)).
- **Building the figure overlay blocked the page on very large loads**: about 2 s per 20 million rows, 48 s at 200 million. It is now built in steps and a worker, with its progress shown ([Measured again](#measured-again-after-the-fixes)).
- **With figures on, the page sent 0.8 to 1.6 MB a frame** to the viewport: the trails, made whole every frame on loads past 8 million rows. The viewport keeps them now; a frame carries 26 kB at 20 million rows.
- **Single long tasks with figures on**: the timeline's marks worked out the overlay's unit index in one go (206 ms at 20 million rows), a unit's flight data read the rows of other matches without a step (134 ms at 100 million), and the GPU figures counted their chunks over every row at once (250 ms at 200 million). All three now run in steps.

- **Figures vanished for a third of a second when the team map was switched** (2026-12-14), in the desktop app with the figures placed on the GPU. Switching it sends the load to the viewport again, and the viewport dropped the figures it had until the new ones were uploaded (25,000 figure pixels to none for 20 frames, both times). The viewport and the page now keep drawing the old figures until the new ones are whole, and the timeline keeps its place when the rows are the same. A gate plays a match and switches the team map before every app build and in CI ([`check-figure-flicker.mjs`](ref-tools.md#check-figure-flickermjs)); it failed on the build before the fix.
- **No figure placed by the GPU was drawn in the desktop app** (2026-12-21 to 12-22). The flag for the meshes people are drawn with rode in bit 30 of a mesh's id, and the viewport took that bit off every id; the meshes the model worker builds have ids from 2^30, so the viewport looked for them under other ids (37 figure pixels to the CPU's 30,000 in the gate). The flags now ride in words of their own beside the ids, and the darts' ids (below 0) no longer run into the mesh channel's own headers. The gate compares the two paths now: the GPU's under half the CPU's fails, and a gate that judges nothing keeps the last build.
- **People placed by the GPU stood in other poses than the CPU's** (2026-12-22). The GPU took a person's speed from the curve between two keys, the CPU from the way gone over 0.4 s, leaving out steps faster than anyone runs. In a recording in another unit than metres (the gate's match: 250 units a second, no size said) the CPU's people stood and the GPU's ran flat out, legs in a split or flung out flat; figures drawn three times their size also ran three times too fast for their legs. The GPU now takes the speed as the CPU does and over the figure's size, and the gate compares the two paths' poses figure by figure (median agreement 0.84 before, 0.96 after). Still apart: at a figure size other than 1 the GPU's stride is counted for the figure at true size, so a big walker's feet slide a little.
- **People placed by the GPU had no ring under their feet** (2026-12-22). The CPU draws the team ring under every living person at every team colour setting; the GPU path drew none, in the browser and the app. The place pass now puts one under each person it draws, thin or wide as the setting says, and the near figures on WebGL2 do the same. The pose check had read the missing rings as smaller figures (median 0.89 in the release build).

Still open:

- **The figure overlay's page work per figure**: was 8.2 ms a frame at 1,000 figures and 12.8 ms at 2,000 on the CPU path, with no label from 3,000. Since 2026-12-14 the GPU places them from 1,000 and every unit has its label: 4.1, 4.6, 6.0 and 10.4 ms at 1,000, 2,000, 3,000 and 10,000 figures with the labels on. Still open: the labels' placing at 10,000 figures (about 5 ms a frame) ([Measured again](#measured-again-after-the-fixes)).
- **The overlay copied the rows it shows**: 50.6 bytes a row on the page where the GPU places the figures. Since 2026-12-14 the core builds it from 1,000 figures and the page keeps a tenth chosen by the keys: 3.1 bytes a row ([The overlay built in the core](#the-overlay-built-in-the-core-2026-12-14)). Still open: the core holds the overlay as a second copy of the load's rows (about 28 bytes a row), and under 1,000 figures the page still copies them (65.0).
