---
title: Charts
parent: Filters and tools
nav_order: 7
---

# Charts

**Charts**, one button at the right end of the time line, opens the **Charts bar**: a row of charts between the view and the time line. It is there on every tab with a time line. Charts about one place stand in the world instead, as signs at their area. Every chart can be either.

## The Charts bar

| Tab | It starts with |
|---|---|
| **Heatmap** | knock-outs by class, over the match, and how far apart they fought (where the data has a distance); without events, all moments by class and over the match |
| **Match** | the followed vehicle's speed, height and engine (nobody on foot has these), how many of each side are still alive, then the same as on Heatmap |
| **Race** | the lap's own charts, lined up along the lap |
| **Tactics** | who is first where: seconds from each side's start to the named places by the fastest way, the closest races first; and for a place you click, what players did against the least the map allows. Needs a [movement map](movement-maps.md) of the level |

The charts and the view are linked both ways:

- **Point at a bar** and the view shows only its moments; the bar's head line says so. Move away and the view is as it was. The numbers of the other charts do not change.
- **Click** and it stays, as an ordinary filter. Click again to let go.
- **Click a line over time** and the playhead goes there (on Match), or the time window shows that slice (on Heatmap). Pointing at a time shows nothing in the view.
- **On Match, a line over the match shows the whole match**, with the playhead on it. The other charts count what the view shows at that moment.
- **Pick something in the view** - follow a unit, open its card, or click a moment of the heat - and the marks it belongs to stay bright in every chart, the others dim.

**+ Chart** adds one of everything the view shows. Its settings are those below, with **It stands** (in the bar or in the world) and **Of** (everything, or one of your areas). The **...** menu of a chart shows it as a table, pins it in the world, sends it to an analysis, or removes it. **First charts back** returns the ones the bar began with.

Every row is counted. When the data has more rows than fit the memory for charts, a chart first shows a count from a sample and says so; when nothing has changed for a moment it is counted again over every row and the note goes.

## Charts on an area

A [volume](volumes.md) can carry **charts**: signs that stand in the world beside it, each a chart of the rows inside that volume. They follow the filters, the time window and playback, so a sign over a bridge reads "kills by team at the bridge, so far" while the match plays.

The area's **Charts** part lists every sign that stands with the area: its own charts, and a chart of everything that was put down on its ground. The count on the area's chart button in the world is the same list.

```
            +-----------------+  +-----------------+
            | Rows by team    |  | Rows over time  |
            | Red  ======     |  |      __/\_      |
            | Blue ====       |  |  ___/     \__   |
            +--------\--------+  +-------/---------+
                      \                 /
                       [chart button] -+
                      +----------------+
                     /    the volume  /|
                    +----------------+ +
```

## Add a chart

1. Draw a volume (see [Volumes](volumes.md)).
2. Click the small **chart button** at the volume's top corner. It floats in the view and keeps its size at any zoom. The volume's **Charts** panel opens.
3. Press **Add chart**. A bar chart of the rows inside, by team, stands beside the volume.
4. Pick what the chart shows in the panel; the sign changes as you go.

The same is in the command palette (Ctrl+K): **Add chart to volume: *name***, one entry per shown volume, the selected one first. The **Volumes** panel lists the selected volume's charts under **Charts**, drawn again in the panel's theme, with **Add chart** and **Show the charts in the world**.

## What a chart shows

**Chart** - the kind, chosen by the data's job:

| Kind | For |
|---|---|
| **Bars** | Counts or rates per group: team, class, weapon, player, event type. |
| **Stacked** | Each group's rows split by a second dimension (**Split by**). With **Share**, every bar is 100 %. |
| **Line** / **Area** | A measure over time: **Into each match** (every match from its own start) or the **Data clock**. |
| **Histogram** | How a numeric column is spread: distances, speeds, heights, damage. |
| **Donut** | Parts of a whole, for two to five parts only; more fold into "Other". |
| **Tiles** | The numbers inside: rows, per minute, share of the rows shown, players, kills per death, the median of a column (**Median of**) and the won share. |
| **Matrix** | One dimension against another (**Rows by**), e.g. weapon by team, in one blue from light (few) to dark (many). |
| **Scatter** | Two numeric columns against each other (**Across**, **Up**), binned: a dot's size and depth say how many rows fall there. |

**Measure** - what a mark's value is:

| Measure | Value |
|---|---|
| **Count** | Rows. |
| **Share** | The group's share of the series' rows (of the bar's in a stacked bar, of every cell's in a matrix). |
| **Per minute** | Rows per minute of the time shown, summed over the matches it covers. A bar for one match, or a point along the time, is counted over its own minutes. |
| **Mean / Median / Percentile of a column** | Of a numeric column (**Column**, **Percentile** 1-99). Medians and percentiles are read from 256 fine bins over the column's range, so they are exact to a bin's width. |
| **Won share** | Of the rows whose side's outcome is known ([outcome columns](data-formats.md#outcome-columns)), the share whose side won. Rows, not rounds: the Volumes statistics' **Win rate** counts each player's round once. |
| **Kills per death** | Kill events over death events, from the event column. |

**Group by** - nothing, **Team**, **Player**, **Match**, or any category column. Past **Most groups** (12 bars, 5 parts of a donut, 8 by 8 in a matrix) the smallest fold into **Other**, which stays last.

**Compare** - two sides of every value:

| Compare | Sides |
|---|---|
| **Inside vs outside** | The rows inside the volume against the rows outside it. Picks **Share** when the measure was **Count**: the outside is far bigger. |
| **Team A vs team B** | Two teams, picked by name. |
| **Won vs lost** | Rows whose side won their round against those whose side lost. |

Every row is counted exactly, inside and outside, as long as the rows fit the memory the tab can spare for the charts: half of what is left of its memory budget once the data is loaded. Past that, the rows outside the signed volumes are thinned first to an even sample (every second row, then every fourth...), each kept row standing for the rows it skips, and only then the rows inside. A sign drawn partly from a sample says **from a sample of *n* rows**, *n* being the rows it actually read.

**Rounds** keeps only the rows of rounds won (or lost). **Only rows with** keeps only rows with the values ticked in a category column. Both come on top of the view's own [filters](filters.md).

**Sort** - **Largest first**, **Smallest first**, **By name** or **As in the data**. Time, histograms and scatters keep their axis order.

## The sign in the world

Each chart is a sign beside its volume, joined to the chart button by a thin line in the volume's colour. A volume can carry any number of them.

| Control | Does |
|---|---|
| Click a plate | Folded, a sign is a plate with its name on a thin pole over its place. A click opens it; one sign is open at a time. |
| Drag the title | Moves the sign. A folded chart of everything moves with its place, one on an area stays there. A billboard moves on the screen; a fixed board moves over the ground, **Shift**+drag up and down. |
| Drag the bottom-right corner | Sizes it. |
| ▤ | Shows the values as a table. |
| ✎ | Opens it in the Charts panel. |
| ⇪ | Sends it to an analysis document (below). |
| ⤓ | Puts it in the Charts bar. |
| ✕ | Folds it to its plate. **Remove** is in its panel. |

**Stands as**: a **Billboard** faces the screen and keeps its size in pixels, hanging beside the volume's corner. A **Fixed board** stands in the world, turned to a heading (**Turn to face the camera** turns it to you), sized against the volume's width: it grows as you come nearer and reads correctly from both sides.

Where the level stands between the camera and a sign (or its button), the sign fades; it stays clickable.

Signs keep the dark look of everything drawn over the view in both themes; the Charts panel and the Volumes panel's charts follow the theme.

## Live with the view

Every chart counts only the rows inside its volume that the view shows: the [time window](timeline.md), the filters and the teams shown, and in the team view the match picked. In **Play** a sign follows the playhead a few times a second; **Up to now** makes it count everything from the start up to the playhead, whatever the window. On a line or area chart a hairline marks the playhead.

## Click to filter

Hover a mark for its value (and, for shares and rates, the rows behind it). Click a bar, a part or a cell to **filter the view to it**: the heat and the replay then show only those rows in the world. Click it again to take the filter off.

| Clicked | Filter |
|---|---|
| A team, a player, a category | That team, player or value only. |
| A histogram bin | That range of the column. |
| A time bin | The time window shows that slice, the playhead at its end. |
| A match | That match, in the team view. |

## Send to a document, save with a view

**⇪** (or **Send to document** in the panel) hands the chart to an open analysis document as an embedded chart block: its settings, the volume, the data as drawn, and the rows it was counted from - the filters, the teams shown, the match and the time window (or "up to now") at the moment it was sent. The document shows it without the data loaded, and **Count again** in the document counts the same rows again, whatever the view shows by then (the block's **Rows** setting says **The rows it was sent with**; pick another to count it over all the data or the view instead). Without a document open, the block is copied to the clipboard to paste.

Charts in a document are coloured in the theme of the panel they are drawn in, again whenever the theme changes.

Signs are saved in the browser with the volumes of each dataset, in a [saved view](saved-views.md), and in the session file. In a shared session they sync to everyone: every change is an operation on the sign by its id (add, set, delete), so two people editing different signs never overwrite each other, and the same field set by two is the later one's.

## Performance

Nothing on a sign is worked out per frame.

- **Aggregation in workers.** When a volume gets its first sign (or its shape, the columns the signs read, or whether a sign compares inside with outside, change), the rows go to the workers once, a chunk at a time, and only the rows inside a signed volume are kept - once, however many volumes hold them, with a bit per volume - with only the columns the signs and the filters read (and, for a sign comparing inside with outside, the rest of the rows too). Every later change - a filter, the time window, the playhead - is aggregated there. A new filter on a column no sign reads yet makes one more pass.
- **A build that costs no frames.** The rows are copied between frames, at most 2 ms of copying a frame, each chunk into a buffer that comes back from the worker to be filled again, so a build allocates nothing per chunk. (The columns cannot be handed over without a copy: the page keeps drawing from them, and it is not cross-origin isolated, so they cannot be shared.)
- **Several cores.** The rows are dealt out to several row workers (an eighth of the logical cores, at most eight: the rest stay free for drawing), a chunk each in turn; each folds its share for every sign, and a merging worker adds the shares up, every value being built from sums.
- **The frames come first.** The workers work in steps of a few milliseconds. While they work, the page watches the time between frames (only that - nothing is read back from the GPU): when frames come late, as on a machine busy with other work, the workers rest three quarters of the time and the build copies less a frame, until the frames are on time again. A filter change then takes longer; the view does not stutter.
- **Shared scans.** A change of filters or window is worked out once per row worker, not once per sign: the rows shown are kept as a mask, updated only where the change can reach (on time-sorted data, just the rows the window gained and lost), and the mask before the change is kept beside it. Every sign folds the rows that left out and those that came in - every value is built from counts, sums and fine histograms that subtract as easily as they add - or, when more changed than is shown (or it fell more than one change behind), starts over from the rows shown. Nothing is allocated per change: the rows to fold are gathered a block at a time from the masks. Signs with the same settings on different volumes are folded together, each row read once for all of them. Each sign also remembers its numbers for the last few sets of rows, so a filter taken off again is no work at all.
- **Incremental in playback.** While the window only slides forward, only the rows it gained and lost are touched. The playhead is sent a few times a second, not each frame, and a result goes back only when it changed.
- **Painted when it changes.** Each sign is a canvas painted only when its data, size or hover changes, a few signs a frame at most; a frame only moves the signs.
- **Hidden-by-the-level tests** are a few CPU rays a few times a second against the level's index, never a GPU readback.

## For developers

The charts are the shared module `src/charts/` (see `src/charts/index.ts`), used by these signs and by the analysis documents:

- `types.ts` - `ChartSpec` (kind, measure, group, diff, filter, sort) and `ChartData` (groups by series of values), plain JSON.
- `aggregate.ts` - rows (`RowTable`) to `ChartData`, incrementally (`createAgg`, `addRows`, `advanceAgg`, `finishAgg`). Pure, worker-safe.
- `palette.ts` - the categorical slots for each theme, validated with the dataviz method against the panel surfaces (dark `#0e1218`: every check passes; light `#fbfcfd`: aqua, yellow and magenta under 3:1, so charts carry a legend and a table view), team colours from the team palette, `readTheme` from the design tokens.
- `draw.ts` / `ChartView.tsx` - drawing onto a canvas with hit regions, tooltips and the table view.
- `block.ts` - a chart as a document block (`heat3d.chartBlock/1`); documents register where blocks go with `registerChartBlockSink`.
- `run.ts` / `runWorker.ts` - one chart counted over all the data, the view's rows or one volume's, in a worker: the analysis documents' charts (a sign's block keeps the rows it was sent with as rules, `SavedRows` in `volumes/scope.ts`).
- `convert.ts` - the documents' expression charts (`exprSpec.ts`, counted by the Compare engine in `exprRun.ts`) as `ChartData`, so they are drawn the same way.

The analysis documents ([Notes and analyses](notes-and-analyses.md)) draw every chart block with this module - in the preview with `ChartView`, in an export as a PNG (`chartPng`) - and their chart editor offers every kind with the same settings form as a sign (`src/ui/charts/ChartSpecFields.tsx`).

The signs are `src/volumes/signs/` (the sign, its op-log store registered as the shared document `signs` in `src/state/sharedDocs.ts`, the row workers `worker.ts`, the merging worker `mergeWorker.ts`, what they say to each other `protocol.ts`, the shared scans `scan.ts`, and the page's side `client.ts`) and `src/ui/signs/` (the overlay, the panel). `tools/smoke-signs.mjs` drives them in a browser; with `ANALYSIS_GPU=1` it measures, on 50 million rows, the frames while the first sign is added, the frames with 20 signs live during playback, and how long 20 signs take to show fresh numbers after a filter change (`?signWorkers=N` sets the row workers).
