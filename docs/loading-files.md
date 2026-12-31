---
title: Loading files
parent: Getting data in
nav_order: 1
---

# Loading files

This page shows how to give 3DHeat your files and what it does with them. Drop a folder, and it picks the files that hold positions and merges them into one picture.

1. With nothing loaded, press **Open files…** or **Open folder…** in the middle of the view - or drop files or a folder anywhere on the view. (The same buttons are at the top of **Source**, the first panel of the Heatmap sidebar.)
2. The files go to the **Source** panel.
3. Read the selection line and the **Memory estimate** (see the picture below).
4. Press **Load**.

![The Source panel after dropping a folder of ten matches: 1 the selection line, 2 the Memory estimate at fits, and 3 Load 10 files](assets/img/en/loading-files-source.webp)

*After you drop a folder, 3DHeat tells you what it found and whether it fits.*

Files are loaded in the **Source** panel at the top of the Heatmap tab's sidebar. Everything selected at once becomes **one** dataset.

## What do you want to see?

After you pick files, the card in the middle of the view asks **What do you want to see?** Only what you pick is read, so far more matches fit in memory. One match that fits in memory has no such question: press **Load**, or **Load only a part of it…** to get the choice.

| Choice | What is loaded | Shown for |
|---|---|---|
| **Kills and deaths** | Only the kill and death rows, with who, with what and on which side | files with an event column |
| **Where everyone goes** | Only the position rows (where the file marks them), with the vehicle or class and the side | every file |
| **Hits on vehicles** | Only the hits, in the [vehicle-hit analysis](vehicle-hits.md) of the **Vehicles** tab | War Thunder, DCS World, IL-2 |
| **Hits on people** | Only the hits on players, in the [person-hit analysis](person-hits.md) | Counter-Strike 2, VALORANT, Arma 3, Siege, Squad |
| **Everything** | Every row and the columns the [load plan](pre-filter-and-column-costs.md) keeps (the default) | every file |

Pick one, then press **Load** (**Load the hits** for the hit views). The choice sets the [pre-filter and the columns](pre-filter-and-column-costs.md) for you: columns the view does not need stay in the files and are read later if a panel asks for them, so nothing is lost. A choice the files cannot give is not listed.

**Still too much.** When even that does not fit, the card offers [whole matches](memory-and-budgets.md) and **Still too much. Only one map?**: pick a map and only its matches load. In the hit analysis, a load that fills memory stops and asks **Keep only the vehicles you want?**: tick them and press **Read again with only these**; the hits on other vehicles are not kept, so every match fits.

**Switching.** Once loaded, the Source panel says what you see (*You see: Kills and deaths.*) with a button for each other view; the hit analyses have the same buttons at the bottom of their load section. A switch lets go of what is loaded first, then reads the same files again for the new view, so memory only ever holds one view. The code is in [`src/data/purpose.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/purpose.ts); `node tools/smoke-purpose.mjs` checks every step in a browser.

## Two recordings of one match

When two of the files show the same match, recorded by different players, the card says so and offers **Show as one match**: everybody once, on one clock, with what either of them saw. If it only looks that way, you are asked. The answer is remembered for these files, and **Show apart** undoes it. See [One match, several recordings](same-match.md).

## Choosing files

With nothing loaded, the view shows the start screen: **Open files…** (the main button), **Open folder…** and **Open session…**, the kinds of file that open, the last session kept in this browser when there is one, and how many levels are ready to put under the data. Files dropped anywhere on the Heatmap view go to the Source panel the same way. The side panel comes up on the **Load** group, so the mapping and **Load** are in sight.

| Control | What it does |
|---|---|
| **Open files…** | A file picker that accepts one file or several. |
| **Open folder…** | A folder picker (the browser's `webkitdirectory` picker); every file in the folder tree is offered. |
| **Open session…** | Opens a saved `.3dheat-session` file in the session panel: its views, notes, marks and board, and the data it was made on by name ([Saving and opening a session](multiplayer.md#saving-and-opening-a-session)). |
| **Take up the last session (time)** | Shown when this browser kept a session: restores it, and says which data files to open again. |
| **Drop files or a folder here** (the drop zone) | Drop any mix of files and folders. Folders are walked recursively. Clicking the drop zone opens the same picker as **Open files…**. |

The pickers accept the file types in the [list of loadable files](data-formats.md#files). In short: `.parquet`/`.pq` are read as Parquet, `.csv`/`.tsv`/`.txt` as delimited text, `.acmi` (Tacview), OCAP `.json`/`.json.gz` and the GPS formats (GPX, KML, KMZ, NMEA, IGC, FIT) go through their own readers, and `.3dheat` match containers load as the tables they hold ([One file a match](container.md)). A container that cannot be read is skipped as *not a csv/parquet file*. A level's model (`.glb`, `.gltf`, `.obj`, `.stl`, `.ply`) picked or dropped with the data is loaded as its level, in place of one found in the levels folder (the chip says *from your files*); a `<Level>.layouts.json` picked with it gives its game-mode layouts. Neither counts as a match or a skipped file.

Dropped folders are walked to a depth of 12 levels, as a guard against symlink loops; every file is listed, however many (a folder of thousands of matches holds tens of thousands of files with their sidecars). What they cost in memory is decided before **Load** (see [Memory and budgets](memory-and-budgets.md)), which offers some whole matches instead of all.

## Which files are kept

Before anything is read, the selection is filtered ([`filterDataFiles`](https://github.com/Holdi601/3DHeat/blob/main/src/data/filePick.ts)):

- A file with another extension is skipped: *not a csv/parquet file*.
- A file of 0 bytes is skipped: *empty (0 bytes)*.
- **Converter sidecars** - the raw data a converter keeps beside a match's table, `<match>.messages.parquet`, `.events.parquet`, `.raw.parquet` and the others listed in [Converters keep everything](converters.md) - are skipped: *a converter's sidecar*. To open one, pick or drop it on its own (or only sidecars): a selection of nothing but sidecars loads them like any table. The JSON beside a table (`.match.json`, `.course.json`, `.level.json`, `.meta.json`, `.summary.json`, `.session.json`, `.hints.json`, `.layouts.json` and `.terrain.json`) is never offered as positions.
- **The movement-file rule.** If any file in the selection is named `movement*.parquet`, `movement*.csv` (and the other extensions) - `movement.parquet`, `movement_1.parquet` and so on - then every other data file is skipped: *not a movement file, and this folder has movement files*. Telemetry exports often hold one table of positions beside dozens of tables without positions, and only the former can be drawn. A folder without any movement file loads all its data files. Example: a folder with `movement_1.parquet`, `kills.parquet` and `shop.parquet` loads `movement_1.parquet`; the other two are listed as skipped. Example: a folder with `movement_1.parquet`, `kills.parquet` and `shop.parquet` loads `movement_1.parquet`; the other two are listed as skipped.
- The kept files are sorted by their path inside the selection, so the same folder always produces the same dataset and the same colours.

The panel then shows the selection (a single file's name, or `folder (N files)` using the longest common folder), the number of files, their total size and the total row count - exact when every file is Parquet, marked `≈` when any is CSV. Skipped files are listed with their reason, the first four by name.

## Reading the schema

The **first** file of the selection is opened to describe the schema ("Reading schema"): its column names, its first 50 data rows, which columns look numeric and, for Parquet, each column's logical type and the `heat3d` footer entry. A folder of exports of one table shares one schema, so one file stands for all. Then every file is measured ("Counting rows"): a Parquet footer gives the exact count in one small read; a CSV's count is estimated from the average line length of its first megabyte.

The [Column mapping](column-mapping.md) panel opens with the auto-mapped guesses, and the [memory estimate](memory-and-budgets.md) appears above the **Load** button.

## Messages before loading

Under the selection the panel lists, from [`validateMapping`](https://github.com/Holdi601/3DHeat/blob/main/src/data/validate.ts):

- **Errors** (red) - the load cannot start: fewer than two position axes, the same column on two axes, a mapped column that is not in the file, a position column that does not look numeric, a time column whose sampled values are text while the unit is a number (every row would read as NaN and land at time 0), a time column set to ISO-8601 none of whose sampled values parses as a date, a unit scale of 0.
- **Warnings** (amber) - it will load, but probably not as meant: a group column that takes a distinct value on most sampled rows (so it is an id, not a group), a `DATE` time column (every row of a day shares one instant), look direction set without its columns.
- **Notes** - what the mapping implies: drawing on a plane when one axis is unmapped, no timeline without a time column, no tracks without a person column, and without a group column one colour for everything and a difference that can only split on a column kept for filtering.

## Loading

The **Load** button reads *Load file*, *Load N files*, or *Load N files (1 in K)* when a [decimation stride](memory-and-budgets.md#decimation) is set. It reads *Too large - reduce or decimate* and is disabled when the [fit check](memory-and-budgets.md#the-fit-check) says the load will not fit; it is also disabled while the mapping has errors or another load is running.

While loading, the panel shows the current step (with `[file/files]` in front when there are several files), the rows read so far, a progress bar, and **Cancel**. Cancel terminates the ingest worker, and with it any parser workers it started.

The page keeps drawing while it loads, because the work happens in the background. You see the current step, the rows read, a progress bar and **Cancel**. After the last file the panel shows the steps *Putting rows in time order*, *Reordering columns (n of m)*, *Measuring extent*, *Building the roster*, *Summarising sessions* and *Computing lifetimes*, then *Uploading N rows to the GPU* for one frame, so a long upload is never mistaken for a freeze.

### How it works

The load runs in a Web Worker ([`ingestWorker.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/ingestWorker.ts)). With several files and more than one [parser thread](memory-and-budgets.md#parser-threads), up to that many files are parsed **at once**, each in a parser worker of its own ([`parseWorker.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/parseWorker.ts)), as far as the RAM budget leaves room; they are still merged one at a time in the order of the selection, so the dataset is the same as a one-at-a-time load. While several are in flight, the progress line names the file that last reported, and the bar and row count add up every file in flight. With one thread, or a single file, files are parsed one after another in the ingest worker itself. Only the columns the mapping names are read: an unmapped column of a Parquet file costs nothing; a CSV is scanned byte by byte but only mapped fields are decoded.

## Several files become one dataset

When more than one file is loaded ([`ingestFiles.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/ingestFiles.ts), [`builder.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/builder.ts)):

- **One roster.** Persons, groups, sessions and category values are dictionaries shared across all files, so the same player in two exports is one person with one track.
- **One time origin.** Times are kept as 64-bit seconds while merging and rebased onto the earliest time of the *whole* selection, then stored as 32-bit seconds from that origin. Four exports from four afternoons are placed in their real order, not stacked on top of each other.
- **One time order.** Rows from all files are sorted by time with a radix sort (see [the sort ceiling](memory-and-budgets.md#the-sort-ceiling)).
- **A `Source file` column.** Every row remembers which file it came from, as a category column named `Source file`. It appears in [Filters](filters.md) and as *Source file - compare two loads* in the [difference split](difference.md). A single-file load does not get it - a constant column would cost 4 bytes a row to say nothing.
- **Missing columns.** A file that lacks one of the *filter* columns simply contributes no values for it (without a *visible* or *alive* column, everyone in that file counts as visible and alive). A file that lacks a mapped *role* column (X, time, person, ...) fails with *file has no column "name"*; in a multi-file load that file is skipped and the others still load, and the skipped files are listed on the dataset. A single-file load that fails reports the error.
- **Shortfall warning.** When the rows loaded are less than 95% of the rows counted beforehand, the dataset carries a warning with the missing share - from unreadable files or from rows without a usable position, which are dropped on the way in.

## After loading

The new dataset replaces any previous one. On every load ([`setDataset`](https://github.com/Holdi601/3DHeat/blob/main/src/state/store.ts)):

- all filters and group visibility are cleared;
- the difference split by group is reset: the first half of the groups (rounded up) positive, the rest negative;
- the sprite radius is set to the horizontal extent / 120 and the saturation to an analytic estimate; cube size, look ray length, fly speed and the near/far planes are set from the extent (see [Sessions, persons and groups](sessions-persons-groups.md#entity-size));
- the box replay session is set to the session with the most rows;
- the line heat routes are guessed afresh ([Line heat](line-heat.md));
- the view mode falls back to **Heat** if the current mode is not supported by the new data; the timeline falls back to **All** without a time column and the history to **Cumulative** without lifetimes;
- the playhead is parked at the start and playback stops;
- the camera frames the whole dataset from the default direction (looking along -Z, pitched down about 36°).

The top of the **Source** panel then shows what is loaded: the dataset's name (the selection, the row and file counts, and the stride when one was used), `N teams · N persons · Ns span`, and every warning the load produced, in amber, for as long as the dataset is loaded. **Unload the data** there removes the dataset, **Unload the level** the level, and **New: other level and data** both, then opens the load step; none of them comes back by itself at the next start.
