---
title: Difference
parent: Heat modes
nav_order: 5
---

# Difference

Red where team A was more, blue where team B was, nothing where they were equal.

**Difference** (key 2) is signed heat. Rows of one population add heat; rows of another subtract it. Where the two overlap evenly the result is zero and fully transparent; where one dominates it shows in that side's colours - by default warm (transparent → red → yellow → white) for the **+** side and cool (transparent → blue → violet → pink) for the **−** side, so the strongest of either side never looks alike. The [colour scale](colour-and-exposure.md#the-colour-scale) over the view names both sides and says what the colours mean in numbers.

![Difference heat: red where the + side was more, green and blue where the - side was more](assets/img/en/difference-split.webp)

## How to use it

1. Press `2` (or pick **Difference** in the mode bar).
2. Under the mode bar, **Compare** offers **Teams** and, where the data says who won, **Won vs lost** (see [Won against lost](#won-against-lost)). Any other column: open **Difference split** in the sidebar.
3. Choose what to **Split by**: usually *Groups*.
4. Put one group (or value) on **+** and another on **−**.
5. Read the colours: warm means the + side, cool means the − side. The panel warns if one side has no rows (see [Messages you may see](#messages-you-may-see)).

*Which* two populations is the whole question, so the split can be any retained column, not only groups. Rows that fall on **neither** side are **left out**, not counted as zero: that is what makes a split over two of many values compare exactly those two, and it composes with the [filters](filters.md) - filter down to one map, then split that by build.

The mode needs two sides: a group column with at least two groups, or a split over a column kept for filtering. On data with fewer than two groups a load starts with a column split - the *Source file* column of a multi-file load first, otherwise the first category column with two values, otherwise the first numeric column with a span - so *compare two loads* works on data without any groups. Only data with neither leaves the mode unavailable; so does a column split left with nothing on one side.

## Won against lost

Right under the mode bar while Difference is on:

| Control | What it does |
|---|---|
| **Compare**: **Teams** / **Round won vs lost** / **Match won vs lost** | Teams: the groups set on + and − in the [Teams list](teams-list.md). Won vs lost: the rows of a side that went on to win on **+**, of a side that went on to lose on **−**, by the [outcome columns](data-formats.md#outcome-columns) (*Round* where the data has rounds; a game without rounds has one button, **Won vs lost**). |
| **Side** | *Every side*, or one team: then team 1 won is set against team 1 lost, not the winners of either team against the losers of either. It shows only that team (the Teams list's ticks). |
| **Each half**: **As counted** / **Per row** / **Per match** | How each half is scaled before they are set against each other. *As counted*: as many rows as it has, so the half with more rows is hotter everywhere. *Per row*: divided by its own rows (the same as [Compare shares, not counts](#compare-shares-not-counts)). *Per match*: divided by the matches it has rows in - one match won against one match lost; where the data has no match (session) column it is not offered. Won vs lost starts on *Per match*. |

The line below says what each half holds: *+ won: 318,703 rows in 5 matches; − lost: 155,768 rows in 3 matches. Each half scaled to its own matches.*

To set two pictures side by side - won and lost, two filters, two loads - lock the [colour scale](colour-and-exposure.md#the-colour-scale) first: every view is then coloured on the same scale.

## Two rounds against each other

Where the data has rounds, **Compare** also has **Two rounds**: one round on **+**, another on **−**, picked in the two lists, with a button between them that swaps them. Each half is scaled to its own rows, so a long round is not hotter for being long. With several matches loaded, round 3 is round 3 of each of them; pick a match first to see that one's.

In the new layout the way there from [Match](match-replay.md) is one click: lay a second round over the one you watch (**2nd round**, or `Ctrl`+click a round in the strip), then press **As heat** beside it. It opens the heatmap of the match you watched with these two rounds against each other.

To set the two sides of a round against each other, choose **Teams** and filter **Round** to that round.

## The Difference split panel

Shown in Difference mode, below the heat panels.

**Split by** offers:

| Option | Shown as | Split rule |
|---|---|---|
| Groups | *Group (N)* (when there is a group column) | Each group on +, − or neither, set in the [Teams list](teams-list.md) |
| A category column | *column (N values)* | Values on +, − or neither |
| A numeric column | *column (numeric)* | A value range for each side |
| The file of origin | *Source file - compare two loads* (when several files were loaded) | Files on +, − or neither |

Only columns kept under *Keep for filtering* at load time are offered.

### Compare shares, not counts

**Compare shares, not counts** (default off) weights each side by one over its own row count, so a side with five times the rows does not win by numbers alone. The colour then shows where each side is proportionally more common than the other. Use it when the two sides have very different amounts of data, for example two sessions of different length.

### Messages you may see

The panel warns when the picture is not a real difference:

| Message | Meaning |
|---|---|
| *N + / M −* (or *N + / M − / K unused*) | How many values are on each side (and on neither). |
| No row in the window is on the **+** side | Only the **−** side is drawn. Move the timeline window or change the split. |
| No row in the window is on the **−** side | Only the **+** side is drawn. |
| No value is on either side | The difference draws nothing. Put at least one value on **+** or **−**. |
| *column* cannot be split this way | The chosen column does not fit the split. Choose the column again. |
| The split column did not fit in GPU memory for N of M chunks | Those rows are not drawn. Raise the GPU budget under Performance → Resource budgets, or load fewer rows. |

### By group

The panel just points at the [Teams list](teams-list.md), where each group has a **+** and a **−** button. On every load the first half of the groups (rounded up) is put on +, the rest on −; **Split evenly** in the Teams list does the same again. A group on neither side, or hidden with its checkbox, contributes nothing.

### By category values

| Part | Meaning |
|---|---|
| `a + / b − / c unused` | How many values are on each side and on neither. |
| **Clear** | Puts every value on neither side. |
| Value list | Each value with a **+** and a **−** button (click the active one again to take it off that side). An empty value is listed as *(missing)*. |

Choosing the column puts its first value on + and its second on −. When neither side has any value, the split falls back to groups rather than showing an empty frame. *Source file* works the same way, one value per file - this is how two exports, two test runs or two builds are compared.

### By range

| Part | Meaning |
|---|---|
| Hint | The column's minimum and maximum. |
| **Positive range (+)**, **from** / **to** | Rows with a value in this range, inclusive at both ends, add. |
| **Negative range (−)**, **from** / **to** | Rows in this range subtract. |
| **Split at the midpoint** | Sets + to [minimum, middle] and − to [middle, maximum] - also what choosing the column does. |

A value in both ranges counts as +. The ranges do not have to cover the column; values in neither are left out. *The first two minutes against the last two* is a range split on a time-like column.

## Share of +: the win-rate map

**Difference** / **Share of +** at the top of the panel chooses what is drawn. *Share of +* colours each place by the + side's share of the rows on either side there, against that share over everything shown: warm above it, cool below, nothing where it is the same, and nothing where a place has too few rows. With the won rounds on + and the lost on − it is a win-rate map; **Round win rate** and **Match win rate** set that up in one press where the data has [outcome columns](data-formats.md#outcome-columns). See [Win rate](win-rate.md).

**Round: won vs lost** and **Match: won vs lost** set up the same sides as a plain difference, each half per match (see [Won against lost](#won-against-lost)): the winning side's rows on **+**, the losing side's on **−**, so the map shows where winners were more than losers rather than a share. The outcome filters (**Round result**, **Match result**) narrow every other view the same way, events included.

## Colours

The **Heat colours** section shows two ramp editors in this mode: **Positive (additive teams)** and **Negative (subtractive teams)**, the positive one with its reset button (*Reset to transparent → red → yellow → white*), the negative one with ready-made scales: **Blue → pink** (the default), **Blue → white** (the scale before 2026-11-28) and **Green → purple** (the first one). The two arms are one warm and one cool arm around nothing, each lighter as it grows; the − arm ends in pink, not white, so the strongest of either side never looks alike, and pink stays apart from every + colour for colour-blind readers too. The composite takes the absolute value of the net heat through the [saturation point and response](colour-and-exposure.md), and picks the negative ramp where the net is below zero. See [Colour and exposure](colour-and-exposure.md#the-ramp-editor).

Use the *Linear* density response when the size of the difference matters: it is the only response where equal colour means equal count.

## For developers

Every row gets a sign of +1, -1 or 0 in the vertex shader ([`POINT_HEAT_VS`](https://github.com/Holdi601/3DHeat/blob/main/src/render/webgl2/shaders.ts)); a 0 rejects the row before any fragment is drawn.

- By group, the sign comes from a group table indexed by the row's group id (the group id rides in the fourth channel of the row's position texel).
- By category, the sign comes from a second table behind the first, filled per category value, and the row's value is read from the column's filter texture; a value past the end of the table is rejected on both backends. Both tables are as long as the groups and the column's values take, in powers of two from 4,096 (`signTableWidth`); WebGL2 keeps them in a texture of rows of 4,096. They are written only when the choice changes.
- By range, the row's value is compared with the two ranges.

Changing the split restarts the accumulation.

**Hidden groups stay hidden with every split.** Under a split by a column the group table no longer carries signs; it holds 1 for a shown group and 0 for a hidden one ([`frameSignTables`](https://github.com/Holdi601/3DHeat/blob/main/src/render/filterTables.ts)), and both tables reach the shader together - two rows of one sign texture on WebGL2, two halves of one storage buffer on WebGPU. A row is drawn only when its group is shown *and* its column value is on a side. So a group unticked in the [Teams list](teams-list.md), or left out by the Match tab's side focus, contributes nothing whichever way the difference is split.
