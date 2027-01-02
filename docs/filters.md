---
title: Filters
parent: Filters and tools
nav_order: 1
---

# Filters

**Filters** hide the rows you do not care about, such as one vehicle class or one event kind, and the picture updates at once. The panel lists the columns kept at load under *Keep for filtering* ([Column mapping](column-mapping.md)), plus *Source file* when several files were loaded.

## Try it

1. Load a dataset and open **Filters** in the sidebar.
2. Under **Vehicle class**, untick *Tank*. The picture changes at once.
3. Press **Clear all filters** to undo.

![The Filters panel: the viewer's own columns (Event type, Vehicle class) first, then the columns from your file](assets/img/en/filters.webp)

The first rows are the viewer's own columns (below). The rows after them come from your file.

## Columns the viewer adds

On load the viewer works out four columns of its own and lists them **first**, with names and values in your language, so the same filter works for every game and data source:

| Column | Values | Worked out from |
|---|---|---|
| **Event type** | 24 kinds: Position, Shot fired, Launch or throw (missile, bomb, grenade), Hit, Miss (weapon ended near no target), Explosion, Damage, Kill, Death, Destroyed, Crash, Ejection / bail-out, Spawn, Despawn, Take-off, Landing, Ground contact, Stop on the ground, Rearm / refuel, Capture / objective, Decoy, Message, Other, Narrowly missed ([near misses](near-misses.md)) | a column called `event`, `events`, `event_type` or `event_name`; each game's own words (`shot`, `burst`, `fired`, `struck`, `flare`, `plant` ...) are mapped to these kinds. The full table: [Event types and classes](ref-event-types.md). |
| **Player or AI** | Player, AI | a column `ai`, `is_ai`, `bot` or `actor`; else `is_player` / `human`; else an account id (`user_id`, `steam_id`; empty or 0 is AI); for Tacview recordings, whether the object has a pilot |
| **Vehicle class** | 17 classes: Fighter, Attack aircraft, Bomber, Other aircraft, Helicopter, Tank, Armoured vehicle, Air defence, Artillery, Truck / car, Ship, Submarine, Infantry, Weapon, Decoy, Structure, Other | the vehicle or unit name (matched against the [figure catalogue](figures.md)) and type columns |
| **Target class** | the same classes | the other party's vehicle (`other_vehicle`, `target_vehicle`, `victim_type` ...) |

Right after them come, where the data has them, **Round** and the [outcome columns](data-formats.md#outcome-columns): **Round result** and **Match result** (*Any*, *Won*, *Lost*) and **How the round ended**, its values in your language. In the new layout both also stand at the top of **+ Filter**, one click for **Won** or **Lost** and a second one to take it off again. In a game without rounds only the match's is there. Filter on them, or split the heat by them as a [win-rate map](win-rate.md).

**Round** is the round's number in its match (Counter-Strike 2, Rainbow Six Siege, Valorant and any other data with rounds), filtered from-to like every number column (1 to 12 is a first half), or round by round: under the from-to there is one button per round, for up to 60 rounds. Click 3 and 7 and you see those two together; click one again to take it out; `Shift`+click adds every round from the last one picked up to there. The pick counts everywhere the filter does: the heat, the figures, the event list, charts, the [team debrief](team-debrief.md), what others see in your session, and the views and links you save. With several matches loaded, round 3 is round 3 of every match; pick a match as well to see that one's. Where the rounds are the table's sessions (`<match> #03`) and it has no round number of its own, 3DHeat adds one.

Only the kinds that occur are listed. Value columns (`cost_*`, `earn_*`, `net_*` and *Cost source*, see [Value weighting](value-weighting.md)) are filterable like any number column: for example untick *estimate* under *Cost source* to keep only priced rows.

A category list with more than 12 values gets a search box (*Search n values*) and an **Only these** button that allows exactly the values that match.

Which columns can be filtered is decided at load time, because they have to be read then. With no retained column the panel says so and points at *Keep for filtering*.

## Side or team

Where the data has teams, a **Side** row (or **Team**, by the column's name) comes right after the Siege buttons: one box per team as the data names it, such as CT and T in Counter-Strike 2, attack and defence in Rainbow Six Siege, or a battle's two teams. Untick one to hide it, or press **Only CT** (one button per team, up to four) to keep just that one. It filters the heat and the figures of the replay alike, in the Heatmap and the Match tab. **All** or **Clear all filters** brings every team back.

The other columns that name a side or team (a `side`, `team`, `faction`, `spawnTeam` or `coalition` column beside the one the teams are by, such as CS2's team names beside CT and T) are always kept at load, so they are listed as category rows too.

## Rainbow Six Siege quick filters

With a Rainbow Six Siege match loaded, the panel starts with buttons that set the filters in one click: **Bullet holes and marks** (the marks left on the level), **Marks with a shooter** and **Marks with a weapon class** (those a shooter, or a weapon from the shooter's kill in the same moment, was worked out for; split or filter them further by `byOperator` or `byItemClass`), **Plant and defuse attempts**, **Interrupted attempts** (started, not finished, where the player stopped) and **Reinforcements** (where a wall or hatch was reinforced, at the defender the converter infers). Each replaces the filter on the event column and keeps the rest; **Clear all filters** undoes it. The columns are described in the converter's documentation.

## Numeric columns (range)

![A range filter (money lost) with both ends dragged in](assets/img/en/filters-numeric.webp)

| Part | Meaning |
|---|---|
| Name, and `min ... max` | The column, and the current range (the column's full range while no filter is set). |
| First row: number box and slider | The lower bound. Dragging the slider above the upper bound pushes the upper bound with it. |
| Second row: number box and slider | The upper bound. Dragging below the lower bound pushes it too. |
| **Reset *column*** | Removes this filter. |

The sliders cover the column's minimum to maximum in 1,000 steps; the number boxes accept any value. A row passes when its value lies within the range, both ends included. Large values are shown in exponent form (`1.23e6`).

## Category columns

| Part | Meaning |
|---|---|
| Name, and `allowed/total` | The column, and how many of its values are allowed. |
| Value list | A checkbox per value; an empty value is shown as *(empty)*. |
| **All** / **None** | Allow every value / no value. |

Allowing every value removes the filter.

## Rules

- **Any number of filters at once.** The header shows how many are active. Every one is applied, a selection in [Entities](entities.md) (or the Match tab's player focus) included. A filter that lets everything through - every value ticked, a range over the whole column, *Any* for won or lost - is no filter and is not counted.
- **A category column may have any number of values that come back**: thousands of matches or names are a list to scroll and search like any other. Past 4,096 values a column needs 64 rows a value over the whole load; one with a value every few rows (a key, a record number) is an id and is not kept, unless you tick it yourself in the Data panel. No column holds more than 8,388,608 values.
- **Filters combine with AND** across columns; within one column the ticked values combine with OR, and unticking a value excludes it. They also combine with team visibility, the difference split, the time window, the distance cull and the [slice](slice.md).
- **Changing a filter restarts the accumulation and re-meters the exposure** a few frames later, because filtering can change the density a lot ([Colour and exposure](colour-and-exposure.md#auto-exposure)).
- **Clear all filters** removes every column filter and the side filter. Team visibility and player selections set elsewhere are kept.
- Column filters change the heat modes. They do not change the figures of the [figure replay](box-replay.md), which follow the side filter, team visibility and the Entities selection. The side filter and the Entities selection change both.
- In [line heat](line-heat.md) a filter is tested on the row each segment *ends* at.
- On every new dataset, all filters are cleared.

## For developers

**Pass bits.** There is no cap on filters. When a filter changes, both renderers fold every active filter into one pass flag per row on the GPU, in the same frame: WebGL2 draws one pass per filter into a byte per row (`FILTER_PASS_FS`, multiplied together), WebGPU dispatches one compute pass per filter into a bit per row (`FILTER_PASS_WGSL`, ANDed). The heat pass then reads one flag per row, however many filters there are, and a steady frame does no filter work at all. Each filtered column is put on the GPU once, 4 bytes per row, the first time it is filtered; it is only read while the flags are rebuilt, so the memory budget may take it back. Which filters are active is [`activeFilterFlags`](https://github.com/Holdi601/3DHeat/blob/main/src/render/filterTables.ts), shared by both renderers and both panels; the rule per row is `rowPasses`. Measured on 10 million rows with ten filters (RTX 5080): a toggle, *All* or *None* shows on the next frame, which takes about 1 ms longer than a steady frame.

**Filters the panel does not show.** Two more kinds exist in the application state ([`FilterSpec`](https://github.com/Holdi601/3DHeat/blob/main/src/state/types.ts)):

- a **groups** filter, set by the Match tab when it focuses one side. It hides the other groups in every mode, a [difference](difference.md) split by a column included.
- a **persons** filter, set by the [Entities](entities.md) panel and by the Match tab when it focuses one player. It restricts the figure replay and the heat modes. In the heat it is a category filter over the person ids, applied like any other. Its mask is as long as the list of people, so it applies to every one of them.
