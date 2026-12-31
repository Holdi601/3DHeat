---
title: Memory and budgets
parent: Getting data in
nav_order: 6
---

# Memory, budgets and the fit check

Your computer has limited memory. 3DHeat adds up what your files need and tells you before **Load** whether they fit.

![The Memory estimate at won't fit, with Load every [N] row pre-filled and the Load button reading Too large - reduce or decimate](assets/img/en/memory-and-budgets-wont-fit.webp)

*Too big for this computer? 3DHeat suggests loading every Nth row instead.*

A browser tab that runs out of memory partway through a load crashes and loses minutes of work, and a GPU asked for more than it has either loses its context or slows to a crawl. So before a load starts the Source panel says how much memory it needs, compares that with budgets detected for this machine, and refuses - with a way out - when it will not fit. The model is in [`src/data/memory.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/memory.ts).

## The memory estimate

Shown above the **Load** button once the rows have been counted.

| Line | Meaning |
|---|---|
| **Memory estimate** - *fits* / *tight* / *won't fit* | The verdict, green, amber or red. |
| `N rows · B B/row` | Rows that will be loaded (after the stride) and the steady bytes per row. |
| `RAM X resident, Y peak while loading` | Memory held once loaded, and the high-water mark during the load. |
| `GPU Z · est. load T` | GPU memory for the rows, and an estimated duration at 1.2 million rows per second. |
| GPU name | The renderer's name, when the driver reports it. |
| Messages | Why it does not fit, or is tight, and what to do. |
| **Load every [N] row** | The decimation stride (see below). |
| `Budget: X RAM, Y GPU. Adjust under Performance → Resource budgets.` | The budgets the check used. |

### Bytes per row

| Column | Steady (RAM) | Notes |
|---|---|---|
| Position | 12 | Three 32-bit floats, always (a flat axis is still an array) |
| Time | 4 | When mapped |
| Lifetime | 4 | When time and person are mapped |
| Person | 4 | When mapped |
| Group | 2 | When mapped |
| Session | 4 | When mapped |
| `Source file` | 4 | When more than one file is loaded |
| Each filter column | up to 4 | Per ticked *Keep for filtering* column, less where the files say how few rows hold a value. A load of 65,536 rows or more holds what the values need (below). In the app's core a text (category) column is 2 |
| Each column the load adds | 4 | *Event type*, *Player or AI*, *Vehicle class*, *Target class* when a kept column can give them, and 9 value columns (costs, totals, net, where the price came from) when a kept column names a vehicle or a weapon. The four category ones are 2 in the app's core |

**Columns are kept packed** (`src/data/packed.ts`, 65,536 rows and up). A converted match is wide and mostly empty: most rows are positions, and the columns of shots, hits and damage hold a value on a few rows in a hundred. So the tab keeps a column as what it is:

| A column where | Is kept as | Bytes a row |
|---|---|---|
| every row is the same | that value | 0 |
| few rows hold a value | a bit a row, a count every 32 rows, and the values | 0.25 and the values |
| text, up to 256 different values (65,536) | ids of one byte (two) | 1 (2) |
| anything else | the values | 4 |

Two columns with the same contents (a vehicle's id, its name, its short name) are held once. Measured on made-up War Thunder battles of 154 columns (`src/data/pageMemory.perf.test.ts`, 1.2 million rows): the load holds 206 bytes a row where it held 667, and with the figure overlay and all the Match tab works out from it 287 instead of 1,359. The figure overlay keeps which loaded row each of its rows is, and reads the loaded columns through it.

**The app's core keeps them the same way** (`native/crates/core/src/packed.rs`, `Stored::Packed`): once the page has a column packed, the core reads it from the same shared memory instead of keeping a value a row beside it. A column something in the core needs whole (the figures' tracks, a column worked out later) is made whole for that and let go 15 seconds after its last use; the graphics card's filter columns are read from the packed bytes chunk by chunk.

**The check before a load** knows it too where the files say how many rows of a column hold a value (Parquet null counts, which 3DHeat's converters write): a column counts with what its values need (`keptColumnBytes`), not with 4 bytes a row. Files without those counts are judged at the full width.

In the code, `column.data` still gives the whole array: it is made when asked for and let go 10 to 20 seconds after its last use. What reads single rows, or goes through millions of them, asks for `rowReader(column)` or `cell(column, row)`, which make no array; what keeps a reader for as long as the data is loaded takes `keptReader(column)`, which never holds a whole array; `copyRows` copies a stretch of rows, `tally` counts a text column's values once, and a column with other values is made with `withData(column, data)`, not by spreading the old one. What writes into a column takes `ownData(column)`. `src/data/wideLoadMemory.test.ts` fails when the Match tab's work makes a whole array again.

**Frames and the page's memory** are two things. The browser stops the page now and then to clear away what is no longer used. In a test of its own (Node 24, 1.5 GB held), how *often* it did depended on the arrays made anew in each frame, and how *long* it took on the number of small JavaScript objects alive (1.5 million: 24 to 69 ms on average, against 4 to 13 ms); the size of the arrays held made no difference there, nor did shared memory. So per row and per hit there should be columns, not objects, and a frame should reuse its arrays.

The **peak** adds what the load needs only transiently - 8 bytes of 64-bit time while merging, 12 bytes of sort keys and indices, 4 bytes of permutation scratch (all three when time is mapped), and 4 bytes while the group column is still 32-bit - and multiplies the sum by **1.6**, for the Parquet decoder's working set, the copies that trim a column to length and memory released but not yet returned. Measured on real loads (2026-12-12): 60 War Thunder matches (18.9 million rows) peaked at 334 bytes a row against an itemised 372, 20 of them read without row counts at 424, 30 CS2 matches at 158 against 172; in Edge, 36 War Thunder matches (11.9 million rows) took 6.7 GB in the page's process and 7.3 GB over all of the browser's, against 6.71 GB estimated with 1.4. The factor was 2.0 until then, from a time when each column's oversized first buffer was kept to the end of the load; it refused loads that needed half the memory it claimed.

On the **GPU** each row costs 8 bytes (position and group, 16 bits each), plus 4 bytes (time and lifetime, 16 bits each) when both time and person are mapped. See [GPU memory residency](gpu-memory.md). Filter textures (4 bytes a row per active filter), line heat's segment starts (8 bytes a row while Lines mode is on) and, on WebGPU, the heat binning grid (130-200 bytes per heat texel, 290-430 MB at 1920×1080; see [Heat binning](heat-binning.md)) are not part of this estimate. Rows are held in chunks of 8.4 million, each in buffers of its own, so no GPU buffer limit binds: 420 million rows (4.7 GiB) were resident with WebGL2 and 300 million with WebGPU on a 16 GB card. What decides the rows on the GPU is the GPU budget; rows past it are listed as not resident under **Memory in use**.

## The fit check

Three constraints are compared ([`checkFit`](https://github.com/Holdi601/3DHeat/blob/main/src/data/memory.ts)):

- peak RAM against the **RAM budget**,
- GPU bytes against the **GPU budget**,
- the row count against the **sort ceiling** of 400,000,000 rows, when a time column is mapped.

The worst of the three ratios decides: up to 70% *fits*, up to 100% *tight* (it should load, but expect it to be slow), above *won't fit*. When it will not fit, the panel names the binding constraint and suggests:

- when the pick holds more than one match: [loading some matches whole](#whole-matches), the recommended choice;
- loading every *N*th row, with *N* = ⌈rows / rows that fit⌉, pre-filled in the stride box;
- dropping filter columns, unmapping the time column (which removes the sort and its ceiling, at the cost of the timeline), or raising the budget.

When the budget itself is not a fact about the hardware - the browser capped the RAM figure, the default was held down by what is free right now, or the GPU figure is a guess - the message says so, so you do not reach for a stride you do not need.

### Whole matches

When the pick holds several matches (several tables, or `.3dheat` containers) and loading all of them would need a stride, the load card and **Matches to load** in the Source panel recommend loading **some matches complete** instead: *"Your 120 matches need 28 GB, but there is room for 12 GB. 52 whole matches fit."* The two choices keep different things:

- **Some matches, complete** keeps every row of each match it loads - replays, single fights, who was where - and leaves the other matches out.
- **All matches, 1 row in N** keeps every match but thins each one; the heat looks about the same, single moments get lost.

How many fit is worked out with the same fit check and the same budget as the stride ([`wholeMatches.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/wholeMatches.ts)): each match's rows come from the Parquet footers, its map, mode, start time and players from its container's manifest (or the date in its file name), nothing is loaded to decide. A native-app load is judged against the machine's memory, a browser load against the tab's. Which matches: **Newest first** (the default), **Oldest first**, a **Random sample** (numbered: the same number picks the same matches; *Another sample* draws a new one) or **Pick by hand** (a list with date, map and rows, starting from the newest that fit). *How many* defaults to as many as fit. **Only matches that…** narrows the pick by map, mode, a date range, a player's name or part of the file name, and **Spread evenly across maps / modes** takes the matches in turns from each map or mode, so any number of them is balanced. A pre-filter, a dropped column or a stride typed into the box still work as before; typing a stride chooses thinning.

Once loaded, the Source panel says *52 of 120 matches loaded*, with **Choose other matches** and, when more fit later (memory freed in the native app, a raised budget), **N fit now: load them**. Insights, the win rate of volumes and the other panels that sum matches up say they count only the matches loaded; mass analysis, which reads match summaries, offers to read all of them. In a session the host's choice of matches (way, order, sample, filter, hand-picked list) is part of the view sync: members pick the same matches by name from their own files.

### Decimation

**Load every [N] row** keeps one row in *N*, counted per file. Heat is an average, so every *N*th row gives the same distribution with more noise - the same trade the renderer already makes every frame. The box starts at 1 (*row (all)*); when the selection does not fit, it is pre-filled with the suggested stride unless you have typed into it. The Load button then reads *Load N files (1 in K)*, and the dataset's name records `every Kth row`.

### The sort ceiling

The renderer needs rows in ascending time order, so a mapped time column means sorting every row, with a radix sort over 32-bit keys ([`sort.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/sort.ts)). Past **400 million** rows that is refused rather than attempted in a tab. This is checked before the load, so a selection over the limit is refused with a stride suggestion instead of being read in full and failing at the last step. Near the limit (*tight*) the panel warns that the sort is a long pass with no progress of its own. Without a time column no sort happens and no ceiling applies.

## Resource budgets

**Performance → Resource budgets** (a collapsible line at the bottom of the Performance panel, which reads `Resource budgets - RAM, GPU, cores`). The budgets are detected; the detected figure is the default; and the sliders go no higher than a **ceiling** that is the detected figure except where the detection is known not to be a measurement.

| Control | Range | Meaning |
|---|---|---|
| **RAM for row data** | 256 MiB to the RAM ceiling, logarithmic | The RAM budget for the fit check. Marked *(above detected)* past the detected default, *(max)* at the ceiling. |
| **GPU for row data** | 128 MiB to the GPU ceiling, logarithmic | The GPU budget for the fit check and for uploading rows. Marked *(above detected)* past the detected default, *(max)* at the ceiling. |
| **Parser threads** | 1 to the logical core count, at most 6 | How many files a load parses at once, each in a worker of its own. Default cores - 2 (cores - 1 on four cores or fewer), at most 6. See [Parser threads](#parser-threads) (under For developers). |
| Sources line | | Where each figure came from (`RAM: …. GPU: …. CPU: ….`). |
| **Re-detect** | | Asks the dev server for a fresh memory reading and recomputes every budget. |
| GPU name | | The adapter's short name; the full renderer string is the tooltip. |

### Raising the GPU budget

A GPU budget above the detected figure applies as set: the fit check and the upload take the same figure from one function ([`effectiveGpuBudget`](https://github.com/Holdi601/3DHeat/blob/main/src/render/budget.ts)), which caps it only at the GPU ceiling the slider stops at. So a load the check passes is uploaded in full. Past the detected figure the slider reads *(above detected)*: the number is then your judgement of the card, not a measurement, and setting it higher than the card has risks a lost context or a crawl.

## Memory in use

Once a dataset is loaded, **Memory in use** (in the Source panel) shows what is resident, read from the arrays themselves rather than from the estimate:

| Line | Meaning |
|---|---|
| **RAM** | The dataset's columns in memory, against the RAM budget. |
| **GPU** | Row data and the level on the GPU, against the GPU budget, with the rows resident and the rows that did not fit. Read from the renderer's own counters, without a GPU readback. |
| **JavaScript heap** (developer tools) | The tab's heap and its limit, where the browser reports them (Chromium). On a cross-origin-isolated page **Measure everything** asks `performance.measureUserAgentSpecificMemory`, which includes the workers. |
| Column list (developer tools) | Each column and what it holds, biggest first. Built-in fields are marked *(built in)*; text labels are estimated at two bytes a character. |
| **On demand** | For a load with columns read later: how many of them are in memory and what they hold, the row map, and how many were evicted. Each column is listed with its state - *in the file*, *reading*, *in memory*, *evicted*, *failed* - most recently used first; **Free** gives a column's memory back (never one a filter, the split, the value weight or the route events use). |

When a column read on demand needs room, the least recently used columns that nothing uses are evicted first, until it fits the RAM budget. Only the copy in memory goes: the renderers' copies on the GPU stay until the GPU budget wants the room, so a column read again finds its upload still there.

Columns the Match and Vehicles tabs read once (the hit points, the turrets' angles) also go back when nothing reads them any more, once a load holds more than 4 GB of rows in the page.

When both RAM and GPU are under a quarter of their budgets, the panel says so and offers **Use more fidelity**: full-resolution heat and at least 8 million sprites a frame.

## Huge datasets: the levers

From cheapest to most drastic:

1. **A pre-filter.** Keep only the rows you need (for example kills and deaths) while reading; the rest never take memory. See [Pre-filter and column costs](pre-filter-and-column-costs.md).
2. **Columns read later.** A column marked *later* stays in the files until a filter or panel needs it and costs nothing at load; see [Read later: columns on demand](pre-filter-and-column-costs.md#read-later-columns-on-demand).
3. **Fewer filter columns.** Each is 4 bytes a row and a decode pass; a text column also costs its distinct strings. **Columns and what they cost** lists them, cheapest to lose first.
4. **Whole matches.** Some of the matches, every row of each; see [Whole matches](#whole-matches).
5. **A stride.** Every *N*th row of every match.
6. **No time column.** No sort, no sort ceiling, no 4-8 bytes a row of time and lifetime - and no timeline.
7. **Raise the budgets**, when you know the memory is there.

At render time, large datasets are handled by sampling and progressive accumulation rather than by reducing the data; see [Sampling and budgets](sampling-and-budgets.md).

## In the app and in a browser

The desktop app is bound by the machine only: its memory, its graphics card and its cores. No limit in the app is a fixed amount of memory or a fixed number of rows. A browser tab is bound by the browser too, so it keeps the caps in the last column.

**Set by the machine** (read when the app starts and again every few seconds):

| What | App | Browser |
|---|---|---|
| Rows of a load | Built in the app's core for every kind of file (Parquet, `.3dheat`, CSV, Tacview, OCAP, the geo formats, ISO-8601 times, mixes), judged against what the machine has free, less a margin of 5 % of it (2 to 4 GB) | Built in the tab, judged against the RAM budget, at most 12 GB |
| Category ids | 2 bytes a row in the core (4 for a column of more than 65,536 values) | 1, 2 or 4 bytes a row, as many as the values need; less where most rows hold the same one |
| The page's copy of the rows | What free memory leaves beside the core, within what a page's arrays hold (below); past it every k-th position sample with every event, while the core and the GPU hold every row. When the columns would take over 6 GB of the page, those no view reads by itself (raw values, sight and lock points, engine gauges) stay in the files first; the Filters panel lists them and reads one when it is picked | The rows themselves |
| Hits of the vehicle-hit analysis | In the core, within the machine's free memory less the same margin | Half the RAM budget, at most 3.5 GB |
| Figure models | A quarter of the machine's free memory (the figures kept counted as free), at least 512 MB, and at most the card's own share for them. The page lets a model's vertices go once they are on the card and asks for them again when the card has given them up; a match unloaded gives all of them back | A quarter of what the browser says (at most 8 GB), at most 2 GB |
| GPU rows | What the system allows the app on the card now, less 1 GB or 5 % of the card | The detected or chosen GPU budget |
| Threads reading files | Every core (Parquet, CSV in the core) | Cores - 2, at most 6 |

**Walls of the page itself.** The app's window is a WebView2 page, and these are WebView2's, the same on every machine: past them it fails, whatever is free.

| What | Limit | Why |
|---|---|---|
| Arrays a page holds | 12 GB counted (15.75 GB measured, the rest for the renderer's own buffers); an array refused is said in a notice, and models, unused columns and caches that can be loaded again are let go | One renderer's array memory (V8's sandbox) |
| One array, one shared buffer | 2 GiB: the page's copy stops at 536 million rows (a 4-byte column) | Chromium refuses a larger array |
| Page parsers at once | 6, for the formats the page parses before the core builds them | Their objects share the page's one 4 GB JavaScript heap |
| Rows a time sort takes | 4,294,967,295 in the core (32-bit row ids); 400,000,000 in a browser | The row ids' width |

**Time, not memory.** These keep a frame or a wait short, and are the same in the app and in a browser:

| What | Limit | Why |
|---|---|---|
| Work after a load (deaths, events, person index, sums) | A slice of 2^15 to 2^16 rows a step, within what the frame leaves of 13 ms | A step of a whole person or a whole sort held a frame 39 to 67 ms (165 CS2 matches, until 2026-12-12); steps over 8 ms are kept with where their job started (`window.__heat3dSlices`) and printed by `native/tools/probe-native-load.mjs` |
| Figures' vertices a frame | 45 million before the full builds are drawn from further up (kept in the app too: it guards the frame time, not memory, and past it the detail falls with distance, nothing goes missing) | Frame time of the CPU placing |
| Motion model | Worked out ahead up to 8 million rows; above it figures move straight between samples | Its time after a load |
| Heat-tile window | Rows loaded where the tiles run out of detail: in a browser at most 8 million; in the app as many as this machine loaded in 4 seconds by the last windows (never fewer than 8 million), and what the memory takes | A load of seconds, not minutes, while zooming |
| Analyses | Some work on at most 400,000 kills or samples (manoeuvres 6 million, then a wider gap between samples) | An answer in about a second |

**Value lists.** A category column is kept with up to 4,096 values, and with more while each comes back on 64 rows or more; a column of per-row ids is not, unless it is ticked by hand (8,388,608 values at most). A session column lists at most 100,000 names. These are about what a list can show and what a column means, not memory, and are the same in both.

## Changing the map

One level is in memory at a time: opening another lets the one before go, in the page, in its workers and on the graphics card. A level picked by hand stays drawn until the next one is read, so for that moment both are held. What stays from earlier levels is small: the library's list of names, and compiled shaders.

**Reloading the page or closing a window of the app.** The core belongs to the whole app, not to one window. When a page is reloaded, starts again after a crash, or its window is closed, the core lets go of the matches, hits and half-read loads that page had asked for; the other windows keep theirs.

## For developers

### Levels one after the other

`node tools/check-level-memory.mjs` opens made-up textured levels one after the other in a running 3DHeat (a browser, or the app with `--app`) and fails when an earlier level is still held or the processes hold more after the last than after the first.

### Parser threads

A load of several files parses up to **Parser threads** of them at once, each in a parser worker started by the ingest worker for that load ([`ingestFiles.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/ingestFiles.ts), `parseInOrder`). At 1, or for a single file, files are parsed one after another in the ingest worker itself.

**At most 6 at once** (`MAX_PARSER_THREADS`), however many cores there are, and a saved or passed-in choice of more is brought down to it. All the workers of a tab keep their JavaScript in the tab's one heap (Chromium puts all of a renderer's V8 heaps in one 4 GB cage, the app's WebView2 too), and a parser decoding a big match holds a few hundred megabytes of it. On a 32-core machine the default was 30 parser threads: a folder of 45 War Thunder matches (1.2 GB, 13 million rows) took the tab past that heap at the eighth file ("young object promotion failed"), and the page died without an error, the load never finishing. With 6 the same folder reads in about 20 s and the page's heap stays flat.

Running several at once does not loosen the fit check:

- **The builder is counted first.** The merged columns are allocated for the whole selection before the first file is read, so the files in flight get only what the RAM budget leaves beside them (`parseHeadroom`): position, 64-bit time, look angles, person, 32-bit group, session, filter columns and `Source file`, per row to be loaded - times 2.6 when the row count is a CSV estimate, for a column growing into a larger one.
- **Each file reserves its cost before it starts** (`fileParseBytes`): its rows (from the Parquet footer; a CSV's share of the estimate by size) times the same columns, times **8** - the block itself, the copy beside it while rows without a position are dropped, and the decoder's working set, which for text columns is far larger than their ids. A stride does not reduce this, because files are read in full and decimated afterwards. The 8 is an allowance set by measurement: at 3, or at 5, thirty parser threads took a tab over its limit on 86 million rows with person and session names; at 8 they did not.
- **Another file starts only if its reservation fits** in what is left. A file that has finished but is waiting for an earlier one to be merged keeps its reservation until it is merged.
- **One file always runs.** When nothing is reserved, the next file starts whatever it costs - that is the one-at-a-time load the fit check admitted, so a tight budget falls back to it rather than refusing.
- **A parser thread is ended after 200,000 rows it decoded** and a fresh one takes the next file, which gives its whole heap back at once. Every row of a file counts, whatever a stride or a pre-filter kept: counted by the rows kept, a thread loading 1 row in 37 read 25 War Thunder matches before it was ended, and six of them held gigabytes at once (800 War Thunder matches thinned to fit: 12.8 GB at the peak before, 10.6 GB after).
- **A category column of ids is given up while the files are read** (`givenUpPast` in `src/data/values.ts`): past 2^20 different values and one in eight rows. Every text column keeps one list of the values it has seen across all files. A column of per-row ids grows that list with every file: a War Thunder match holds about 135,000 different turret strings, a JavaScript `Map` holds at most 16.7 million keys, so past about 120 matches every further file failed with *Map maximum size exceeded* and its rows were lost, and the list held gigabytes of the ingest worker's heap on the way. Such a column is not kept as a filter anyway (`valuesKept`), so it is dropped at once, its rows and list freed, later files skip it and the load says which column it was; every other column of every file loads (the same 800 matches, 1 row in 11: 18.3 million rows in 213 s, 10.9 GB at the peak).

The *peak while loading* figure is the peak of a one-at-a-time load, which comes at the sort, after every file has been read. Files parsed side by side can take memory above that figure while they are read; the reservations keep it within the RAM budget, as far as the estimates above are right.

The merge order is the order of the selection, whatever order the files finish in, so the person, group and session numbering, the rows and the `Source file` values are identical to a one-at-a-time load. A file that cannot be read is skipped and listed exactly as before. A parser worker that dies mid-file (most often its heap, the machine short of memory) has that file read once more on a fresh worker; if that one dies too, the whole load ends, as the death of the ingest worker always did, and every parser worker is terminated when the load ends, however it ends. If parser workers cannot be started at all, the files are parsed in the ingest worker instead.

### How the figures are detected

[`detectBudgets`](https://github.com/Holdi601/3DHeat/blob/main/src/data/memory.ts) runs at start-up, again once the renderer exists, and on **Re-detect**.

**RAM, with the dev server.** `start.bat` and `npm run dev` serve the page from a process that can read the machine's memory, at `/__host/memory` (answered within 1.5 s or ignored). The default is what is free now less a margin of 5% of installed RAM (at least 2 GiB, at most 4 GiB), the rows already loaded counted as free; the ceiling is installed RAM less the same margin. When free memory is what holds the default down, the panel says so and suggests closing programs and pressing **Re-detect**. The native app reads it again every five seconds ([The native app](native-app.md#memory-budget)).

**RAM, without it** (a static deployment): no browser API reports free memory, and `navigator.deviceMemory` is rounded down to a power of two and capped at 8 GiB by Chrome and Edge. The default is 60% of `deviceMemory`, further capped at 4 × the tab's free JS heap where the browser reports one, or 4 GiB when nothing is reported. When `deviceMemory` reads exactly 8 (the cap), the figure is flagged as *capped* and the ceiling is 4 × the default, with a note that past the default the number is your assertion, not a measurement.

**One array at a time.** Chromium also refuses any single array of 2 GiB or more, whatever is free. The 64-bit time a load merges in (8 bytes a row) used to be one array: past about 200 million rows its growth was refused and every later file was reported unreadable, so a 300- or 400-million-row load ended up with 200 million rows. It is now kept in segments of 128 MiB ([`SegmentedF64`](https://github.com/Holdi601/3DHeat/blob/main/src/data/growable.ts)), and the time sort makes its keys in the time column's own memory instead of a copy. Every other per-row array is 4 bytes or less, which reaches 2 GiB only at 536 million rows, past the sort ceiling. Measured with `tools/probe-row-ceiling.mjs` (position, time, a player, a team and `Source file` in memory, 8 measures read later): 300 million rows load whole; 350 million are at the limit of what one tab holds (about 13.4 GB of arrays) and fail as often as not.

**Either way**, the RAM default and ceiling are capped at **12 GiB**, the most typed-array memory one Chrome tab can hold whatever the machine has (a page reached about 15.75 GB and failed; 12 leaves room for everything else), and never go below 256 MiB.

**Why the app shows 12 GB too, and where it does not.** The app's window is the same engine (WebView2 is Chromium), and every worker of a page shares that page's 16 GiB of typed-array memory. A load the app's core builds (see [The native app](native-app.md#datasets-built-by-the-core)) keeps its rows in the core's own memory and is judged against the machine instead (`ramCore`); the page keeps a copy of at most a share of the rows. That now includes War Thunder, CS2 and the other loads that gain *Event type*, *Player or AI*, *Vehicle class*, *Target class* and the value columns: the core works them out itself, to the page's plan, over every row it holds. So do Tacview recordings converted before their events were worked out: the core finds those events (and gives each weapon its launcher) the way the page would. Since 2026-12-12 so does every other load: CSV, Tacview, OCAP, the geo formats, ISO-8601 times, files the core cannot open and mixed selections are still parsed by the page's worker, a file at a time, but each file's rows go to the core as they are parsed and the core merges and finishes them (a CSV file the core can open it reads itself). The page then holds the files in flight and its copy, not the load, so these loads are judged against the machine too, and the whole-matches and stride advice on the load card uses the same numbers. Only the browser is held to the tab's 12 GB. The app decides where a load is built from the files and the mapping before the fit check, never after the core has built it. The hits on vehicles of the hit analysis ([Vehicle hits](vehicle-hits.md#in-the-app)) are held by the core too, against the machine's memory less a reserve; the page keeps only the vehicle shown. In a browser they stay within half the RAM budget, at most 3.5 GB. Measured in the app (hidden window, 64 GB machine, about 36 GB free, real converted matches, frames while the view turns):

| Load | Built in | Matches | Rows | Load time | Peak (core / page) | Frames p99 / max |
| --- | --- | --- | --- | --- | --- | --- |
| War Thunder, every column | page (before) | 250 | 28.6 M | 109 s | 1.4 / 13.5 GB | 18.7 / 20.2 ms |
| War Thunder, every column | core | 250 | 28.6 M | 34 s | 13.6 / 0.7 GB | 17.3 / 17.5 ms |
| War Thunder, every column | core | 400 | 45.3 M | 57 s | 20.9 / 0.8 GB | 17.7 / 18.2 ms |
| War Thunder, *moves* | core | 1,000 | 107 M | 27 s | 17.9 / 1.3 GB | 18.9 / 21.5 ms |
| War Thunder, *kills* | core | 4,000 | 0.85 M | 25 s | 1.5 / 1.1 GB | 17.4 / 32.1 ms |
| CS2, every column | page (before) | 100 | 23.2 M | 31 s | 1.6 / 8.2 GB | 20.0 / 69.6 ms |
| CS2, every column | core | 300 | 67.3 M | 22 s | 14.7 / 1.0 GB | 22.7 / 29.6 ms |
| Tacview, events worked out at load | page (before) | 22 | 4.2 M | 9.5 s | 1.0 / 2.6 GB | 18.3 / 25.7 ms |
| Tacview, events worked out at load | core | 22 | 4.2 M | 5.1 s | 1.1 / 0.7 GB | 35.5 / 35.9 ms |
| CS2 matches as CSV | page (before) | 40 | 8.3 M | 23.6 s | 1.3 / 3.1 GB | 17.6 / 25.5 ms |
| CS2 matches as CSV | core | 40 | 8.3 M | 12.4 s | 1.7 / 1.6 GB | 17.5 / 18.1 ms |
| CS2 matches as CSV | page (before) | 165 | 36.7 M | 96.5 s | 1.6 / 6.6 GB | 33.9 / 107 ms |
| CS2 matches as CSV | core | 165 | 36.7 M | 60.6 s | 5.6 / 1.7 GB | 38.9 / 102 ms |
| Tacview recordings (`.zip.acmi`) | page (before) | 30 | 17.0 M | 82 s | 1.2 / 8.3 GB | 17.6 / 18.3 ms |
| Tacview recordings (`.zip.acmi`) | core | 30 | 17.0 M | 35.5 s | 8.0 / 2.1 GB | 17.5 / 18.1 ms |
| Tacview recordings (`.zip.acmi`) | core | 93 | 24.8 M | 47.4 s | 11.0 / 2.5 GB | 17.6 / 18.7 ms |
| OCAP recordings (`.json.gz`) | page (before) | 20 | 59.1 M | 156 s | 1.6 / 17.1 GB | 1007 / 1007 ms |
| OCAP recordings (`.json.gz`) | core | 20 | 59.1 M | 72 s | 17.7 / 9.9 GB | 2074 / 2074 ms |

In the page a War Thunder row with every column kept holds about 470 bytes at the peak, so the tab's 12 GB end at some 190 of these matches (the 250 above went past the budget only because the probe skips the fit check). In the core the same row costs about 470 bytes too, but against the machine's free memory; a CS2 row about 220, a War Thunder row loaded for *moves* about 170. Working the columns out takes the core 3 s for 45 million rows. A Tacview recording's events take it 0.7 s for 4.2 million rows (the Tacview rows were measured with about 16 GB free and other work running; 58 recordings built in the core turned at the same 35 ms p99 before this change, so that is the core path's frame time, not the events). A thousand War Thunder matches with every column would need some 53 GB, more than was free: the fit check then offers whole matches or a purpose, and the purpose choice (fewer columns, fewer rows) is what lets thousands in. The CSV, Tacview and OCAP rows are the other formats (2026-12-12): the page still reads each file, but its rows go to the core as they are read, so the page's peak is the files in flight and its copy, not the load. A Tacview row with all its properties holds about 490 bytes in the page and about 450 in the core: built in the page, the tab's 12 GB end at some 25 million such rows, in the core what the machine has free. The 165 CS2 tables turn at a p99 of 39 ms because the page keeps a copy of all 36.7 million rows, as the CS2 Parquet loads above. OCAP stays the hard case: each recording is read whole in the page before its rows go to the core (a 14 MB `.json.gz` holds a few million rows), so the page's peak is the recordings being read, about 10 GB for the twenty largest; fifty of the largest did not load either way (in the page every file was refused an array, in the core the run stopped after five minutes as free memory ran short). With 51,553 units on the map the view turns at seconds a frame both ways: that is the units, not the build.

**GPU memory.** No web API reports it at all.

- With the dev server, the card's memory is read by `nvidia-smi` (the largest adapter) or, on Windows, from the display adapter's registry value `HardwareInformation.qwMemorySize`. The default and the ceiling are all of it but 1 GiB or 5% (whichever is more), less the level's GPU memory.
- In the native app, the OS's live budget and what other programs hold on the card decide it, read every five seconds, and a drop gives rows back ([The native app](native-app.md#memory-budget)).
- Without a reading, it is inferred: 2 GiB by default; 4 GiB when the largest texture is 16,384 px or more (a discrete card), 1 GiB when smaller; or 8 × WebGPU's `maxBufferSize` when that is larger. The ceiling is then 8 × the inferred figure, because the inference tells an integrated part from a discrete one and nothing finer. The panel says the figure is inferred.
- Never below 128 MiB.

**CPU.** `navigator.hardwareConcurrency` (4 when not reported).
