---
title: Data formats reference
nav_order: 19
---

# Data formats reference

This page lists every kind of file 3DHeat can open, and what a table inside it must look like. A table is rows and columns, like a spreadsheet: every row says where something was and, if you have it, when and who.

What the Heatmap tab reads, column by column, and the hints a Parquet file can carry. (The Race analysis tab reads lap files, and the Match tab match summaries; see [Race analysis](race-analysis.md) and [Match analysis](match-analysis.md).)

## Files

This is the one complete list of loadable files. The **Source** panel and the start screen (**Open files…**, **Open folder…**, or drag and drop on the view) accept exactly these:

| Extension | What it is | Read by |
|---|---|---|
| `.parquet`, `.pq` | Parquet table | the Parquet reader (below) |
| `.csv`, `.tsv`, `.txt` | Delimited text | the text reader (below) |
| `.3dheat` | One match in one file (a ZIP holding the table and its extras) | loads as the table it holds - [One file a match](container.md) |
| `.acmi` (also `.txt.acmi`, `.zip.acmi`) | Tacview flight recording | its own reader - [Tacview recordings](tacview-acmi.md) |
| `.json`, `.json.gz`, `.jsonl` | OCAP recording (Arma 3, Arma Reforger) | its own reader - [Arma recordings (OCAP)](ocap.md) |
| `.gpx`, `.kml`, `.kmz`, `.nmea`, `.nma`, `.igc`, `.fit` | GPS tracks: GPX, KML/KMZ, NMEA logs, IGC gliding logs, FIT sports files | its own reader; positions come from latitude and longitude |

Not loaded as positions: the small JSON files that sit beside a table to describe it (names ending in `.match.json`, `.course.json`, `.level.json`, `.meta.json`, `.summary.json`, `.session.json`, `.hints.json`), and a converter's extra tables (`<match>.events.parquet` and the like, see [Converters](converters.md)) unless you pick them on their own. Anything else is skipped with a reason. How a selection is filtered is explained in [Loading files](loading-files.md#which-files-are-kept).

Empty files are skipped. In a selection that contains `movement*.<ext>` files, only those are loaded ([Loading files](loading-files.md#which-files-are-kept)).

The data is **one row per sample**: a position at a moment, optionally with who, which group, which session, where they were looking, and any further columns. Event rows (a kill, a plant, a shot) can sit in the same table as position rows, told apart by an event column.

## Delimited text (CSV, TSV, TXT)

A smallest useful file, three rows:

```
x,y,z,t,player,team
10.5,2.0,-30.2,0.00,Blue 1,Blue
11.0,2.0,-29.8,0.25,Blue 1,Blue
-4.2,1.5,18.9,0.00,Red 3,Red
```

The columns map themselves ([Column mapping](column-mapping.md)).

Parsed by a byte-level scanner that decodes only the mapped columns ([`csv.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/csv.ts)).

| Aspect | Rule |
|---|---|
| Header | The first non-empty line holds the column names. An empty name becomes `column_N`. |
| Delimiter | Detected from the first 20 non-empty lines of the first 1 MiB, among comma, semicolon, tab and pipe, by **consistency**: the delimiter that gives the same field count on every sampled line wins, then the one giving more fields. Space is never detected but can be chosen; any single character can be typed ([Column mapping](column-mapping.md#the-fields)). |
| Quoting | RFC 4180: fields may be wrapped in double quotes, `""` inside quotes is a literal quote. |
| Whitespace | Leading and trailing spaces, tabs and quotes are trimmed from each field. |
| Fields per row | At most 4,096; more is an error (*is the delimiter right?*). |
| Numbers | Optional sign, digits, optional `.` and decimals, optional exponent (`1.5e-3`). A decimal comma, as Excel writes it in German, French and many other languages (`1,5`, `1.234,5`), is recognised from the first 64 KB and read as a dot; in a file with commas between the columns only a number in quotes can have one. A file whose only commas could be thousands (`1,234`) is left as it is. Other thousands separators and trailing units (`12 m`) do not parse and count as missing. |
| Numeric column | A column is offered as numeric when more than 90% of the non-empty values in the first 50 rows parse as numbers. |
| Row count | Estimated before loading from the average line length of the first 1 MiB. |
| Text encoding | UTF-8, UTF-16 (with or without a mark at the start) and the older Windows character set (windows-1252), found from the first 64 KB. A first line `sep=;` names the delimiter. Files other than plain UTF-8 with dots are rewritten in memory before they are read ([`csvPlain.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/csvPlain.ts)). |

## Parquet

Read with [hyparquet](https://github.com/hyparam/hyparquet), column chunk by column chunk into typed arrays, requesting only mapped columns ([`parquet.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/parquet.ts), [`ingestParquet.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/ingestParquet.ts)).

| Aspect | Rule |
|---|---|
| Row count | Exact, from the footer, before loading. |
| Preview | The first 50 rows, decoded as objects; their values decide which columns look numeric. |
| Integers | `INT32`, and `INT64` (decoded as BigInt) become numbers. |
| Floats | `FLOAT`, `DOUBLE`. |
| Booleans | 1 and 0. |
| Strings | Used for person, group, session and category columns; a numeric-looking string is accepted for numeric roles. |
| `TIMESTAMP`, `DATE` logical types | Decode to instants (milliseconds since 1970); used as a time axis, the unit setting is ignored. |
| Nested columns | Struct and list columns are not meant for any role (they preview as JSON text); untested. |
| Footer metadata | The key `heat3d` is read as mapping hints (below). |

A position, time or look column that holds something other than a number decodes as missing.

## Column roles and types

| Role | Type in the file | Required | Stored as | Limits |
|---|---|---|---|---|
| X, Y, Z | number | two of three | 32-bit float, after the [axis mapping](axes-units-and-time.md) | A row without a usable position is dropped. |
| Time | number in one of the [time units](axes-units-and-time.md#time-units), Parquet timestamp, or ISO-8601 text | no | 32-bit float seconds from the earliest row | Sorting is refused above 400,000,000 rows ([why](memory-and-budgets.md#the-sort-ceiling)). |
| Person | any; dictionary-encoded | no | 32-bit id | |
| Session | any; dictionary-encoded | no | 32-bit id | Labels listed up to 100,000 sessions. |
| Group | any; dictionary-encoded | no | 16-bit id | Up to 65,535 groups, else the grouping is dropped. |
| Yaw, pitch | number, degrees or radians | no | 32-bit float radians | |
| Direction X, Y, Z | number | no (all three together) | converted to yaw and pitch | |
| Filter column, *range* | number | no | 32-bit float | Any number of filters active at once. |
| Filter column, *category* | any; dictionary-encoded | no | 32-bit id | Any number of values that come back; a column of ids is not kept unless ticked by hand ([Filters](filters.md#rules)). |

A Parquet `TIMESTAMP` column kept as a filter column is a *range* of epoch milliseconds - a slider, not a list.

## Outcome columns

Who won, on every row, so a place, a route or a play can be judged by how often its side went on to win ([Win rate](win-rate.md)). The viewer keeps these columns by itself, lists them first in the [filters](filters.md) in the viewer's language, and reads them in the [win-rate map](win-rate.md), the [breakdown](breakdown.md) and the [volume statistics](volumes.md#statistics). A converter for a round-based game (CS2, Valorant, Rainbow Six Siege) or a match-based one (War Thunder) writes all four; the Tacview converter writes them for a DCS server's campaigns where a rounds file says who won ([DCS servers](tacview-acmi.md#dcs-servers-who-won-and-how-each-sortie-ended)):

| Column | Type | Meaning |
|---|---|---|
| `won` | 0/1 (empty where unknown) | the row's side (team) won **the round**; in a game without rounds, the match |
| `matchWon` | 0/1 (empty where unknown) | the row's side (team) won **the match**; empty where the recording does not show the end |
| `round` | whole number, from 1 | the round the row belongs to; 1 throughout a match-based game |
| `roundEndReason` | text | how the round ended (in a match-based game, the match), in the words below |

`won` and `matchWon` are the side's of the row: a T player's rows carry the T side's result, an AI unit's rows its team's; rows that belong to no side leave them empty. A side that swaps at half time keeps its own `matchWon` and takes each round's `won` as it played it. A draw is 0 for both sides.

The end reasons, shared by every game so one filter works on all (a game's own word is mapped where it can be, [`data/outcome.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/outcome.ts)):

| `roundEndReason` | Meaning | Games |
|---|---|---|
| `elimination` | every player of one side out | CS2, Valorant, Rainbow Six Siege |
| `bomb` | the bomb (spike, defuser's target) went off | CS2, Valorant, Rainbow Six Siege |
| `defuse` | the bomb (spike) defused | CS2, Valorant, Rainbow Six Siege |
| `time` | the round clock ran out; War Thunder: decided with both sides' tickets left | all |
| `surrender` | a side gave up | CS2, Valorant, Rainbow Six Siege |
| `draw` | no winner | CS2 |
| `objective` | an objective taken or held (hostage extracted, area secured) | Rainbow Six Siege |
| `capture` | bled out of tickets while the winner held capture zones; DCS: a persistent campaign won by taking every airfield and zone | War Thunder, DCS |
| `tickets` | tickets lost to kills | War Thunder |
| `destruction` | the last vehicles lost at once, no one left to spawn | War Thunder |
| `other` | anything else | |

Name them in the `heat3d` hints' `extra` list too, as any other column. The column names `win`, `round_won`, `match_won`, `end_reason` and `win_reason` are read as the same columns.

### Who won, said another way

Not every source writes `won` per row. The viewer works it out on load, for any file, CSV or Parquet, from one file or many:

- **A winner column.** A column called `winner`, `winning_team`, `winning_side`, `winning_faction`, `round_winner` or `victor` names the side that won the round (`match_winner`, `game_winner` or `match_winning_team`: the match). Where the file has no `won` (no `matchWon`), each row gets one from it: 1 where the winner is the row's [group](glossary.md), 0 where it is another, empty where there is no winner (empty, `draw`, `tie`). Names are compared loosely: `Team 1`, `team_1` and `1` are one side, so are `Terrorists` and `T`, `CT` and `Counter-Terrorists`, `BLUFOR` and `blue`. A winner that names no group but a player (a free-for-all) gives that player's rows 1. The winner column is never guessed as the group, though `winning_faction` sounds like one.
- **`won` as words.** `true`/`false`, `yes`/`no`, `won`/`lost` are read as 1 and 0.
- **Rows left empty.** An event row a converter wrote without `won` (a kill, a plant) takes its side's outcome in the same match and, for `won`, the same `round`, where that side's other rows agree.

The derived columns are called `won` and `matchWon` and behave exactly like ones the file wrote: the **Round result** and **Match result** filters, the win-rate map, **Won vs lost** in the [difference split](difference.md), the breakdown, the [Versus panel](compare-groups.md), the replay's event list and the [mass analysis](mass-analysis.md) all read them.

## Map side columns

A converter may write each row's side of the map, so a team keeps one number on one side of a map in every tool:

| Column | Type | Meaning |
|---|---|---|
| `mapSide` | whole number | `1` or `2`: the side of the map the row's team plays in this match (or this round, where the table has a round column); `0` where it has no side |
| `mapSideFrom` | text | `spawn` (worked out from where the two teams' units first appear), `declared` (stated by the team itself: defence, blue, CT, Radiant `1`; attack, red, T, Dire `2`), `unknown` (`mapSide` 0) |

The team column stays as the game gave it. The viewer loads both columns always and lines teams up by them ([Teams list](teams-list.md#number-teams-by-map-side)). The rule, the same in every converter: [Map side](map-side.md).

## The `heat3d` hints

A Parquet file can carry its own reading instructions in its footer's key/value metadata, under the key **`heat3d`**, as a JSON object ([`MappingHints`](https://github.com/Holdi601/3DHeat/blob/main/src/data/automap.ts)). The viewer applies them over its own guesses when the file is the first of a selection; every entry is optional and every result is still shown and editable in the [Column mapping](column-mapping.md#the-heat3d-hints-in-a-parquet-footer) panel. Anything that does not parse as a JSON object is ignored.

### Schema

```
{
  "columns": {
    "x": string, "y": string, "z": string,          column names for the position
    "time": string,                                  the time column
    "timeUnit": "seconds" | "milliseconds" | "microseconds" | "nanoseconds"
              | "unix_seconds" | "unix_milliseconds" | "iso8601",
    "timeLabel": string,                             what the time counts from, e.g. "since round start"
    "personId": string, "teamId": string, "sessionId": string,
    "lookMode": "none" | "yawPitch" | "vector",
    "yaw": string, "pitch": string,
    "dirX": string, "dirY": string, "dirZ": string,
    "angleUnit": "degrees" | "radians",
    "extra": [string, ...]                           filter columns to keep, most useful first
  },
  "axes": {
    "up": "y" | "z",
    "flipX": boolean, "flipY": boolean, "flipZ": boolean,
    "scale": number                                  must be > 0
  },
  "frame": "right-handed",                           the axes draw the world the right way round
  "entity": {
    "size": number                                   size of one tracked thing in file units, > 0
  },
  "people": {                                        Ready or Not's tables only
    "origin": "centre" | "feet",                     what the height of a person's row is
    "halfHeight": number                             file units from the middle of the body to the feet, > 0
  }
}
```

| Entry | Applied when | Effect |
|---|---|---|
| `columns.x` … `columns.dirZ`, `time`, `personId`, `teamId`, `sessionId` | the named column exists in the file | Sets that role. |
| `columns.timeUnit` | it is one of the seven units | Sets the time unit. |
| `columns.timeLabel` | the time column is the hinted one, its unit is not wall-clock time, every loaded file says the same and no recordings were moved to start together | The timeline reads the file's own time (not the time since the first sample) and says the label after it, as written: `1:23 / 20:00 since round start`. |
| `columns.angleUnit` | `"degrees"` or `"radians"` | Sets the angle unit. |
| `columns.lookMode` | `"vector"` with dirX, dirY and dirZ all set; `"yawPitch"` with yaw set; `"none"` | Sets the look mode. |
| `columns.extra` | it is an array | Replaces the automatic filter list, keeping only existing columns not used by a role; each one is *range* when it looked numeric in the preview, else *category*. Without it, the automatic list is kept minus any column a hint assigned to a role. |
| `axes.up` | `"y"` or `"z"` | Up axis. |
| `axes.flipX/Y/Z` | a boolean | Flips. |
| `axes.scale` | a number > 0 | Unit scale. |
| `frame` | `"right-handed"` | Says that with these axes the world is drawn the right way round, not in mirror image. It matters for the games whose files were once written mirrored (Rainbow Six Siege, Forza, Arma Reforger): one without it is [turned while it loads](axes-units-and-time.md#older-files-in-mirror-image). For any other game it changes nothing. |
| `entity.size` | a number > 0 | [Entity size](sessions-persons-groups.md#entity-size) (multiplied by the unit scale at load). The only way to set it. Read as a person's size (0.8 m): it also sets how many units make a metre, which sizes the figures. From 0.4 to 1.6 the file is taken to be in metres. |
| `entity.metresPerUnit` | a number > 0 | How many metres one world unit is (divided by the unit scale at load). Sizes the figures and wins over `entity.size` for that; use it when one tracked thing is not a person (a ship). A `kind: "wows-replay"` table without it is read as 15 m a unit, a `kind: "wot-replay"` one as 1 m. |
| `people.origin`, `people.halfHeight` | the table is a Ready or Not one | What the height of a person's own rows is: `"centre"`, the middle of the body, which the load lowers by `halfHeight` onto the ground; `"feet"`, the ground already. A Ready or Not table without the entry gives the middle, 92 units over the feet. Rows of shots, impacts and grenades are places in the world and stay. |

### Example

A made-up export of a shooter: Z-up, centimetres, a left-handed world, players about 72 cm wide.

```json
{
  "columns": {
    "x": "pos_x", "y": "pos_y", "z": "pos_z",
    "time": "t", "timeUnit": "seconds",
    "personId": "player", "teamId": "side", "sessionId": "round_id",
    "lookMode": "yawPitch", "yaw": "view_yaw", "pitch": "view_pitch", "angleUnit": "degrees",
    "extra": ["event", "weapon", "map"]
  },
  "axes": { "up": "z", "flipY": true, "scale": 0.01 },
  "entity": { "size": 72 }
}
```

### Writing it

With pyarrow, custom schema metadata is written to the file's key/value metadata:

```python
import json
import pyarrow as pa
import pyarrow.parquet as pq

table = pa.table({...})
hints = {"columns": {"x": "pos_x", "y": "pos_y", "z": "pos_z", "time": "t"}, "axes": {"up": "z"}}
meta = dict(table.schema.metadata or {})
meta[b"heat3d"] = json.dumps(hints).encode("utf-8")
pq.write_table(table.replace_schema_metadata(meta), "movement.parquet")
```

`npm run inspect -- file.parquet` prints a file's schema, which is a quick way to check the column names the hints refer to.

## What the Heatmap tab writes

Nothing is written back to the data. The outputs are:

- videos, as WebM (VP9 or VP8) - [Camera path and video](camera-path-and-video.md);
- a camera pose, copied to the clipboard as text - [Camera](camera.md#pose);
- levels saved in the browser's [level library](level-library.md).
