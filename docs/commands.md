---
title: Commands
parent: Insights
nav_order: 5
---

# Commands

3DHeat has a short list of typed commands. The [assistant](assistant.md) works through them and through nothing else, and **Find anything** (`Ctrl+K`) uses them for what you type: a match, a value to filter by, a finding, a map. Whatever ran one, it says what it did and can be undone.

| Command | What it does | Values |
|---|---|---|
| `pick_match` | shows one match, or all | `match`: name, number or `all` |
| `go_to_time` | goes to a moment of the match shown, or shows a span | `seconds`, `until` |
| `move_camera` | shows everything, looks from a side, or goes to an area or a place | one of `view`, `area`, `x` with `z` (and `radius`) |
| `set_view` | heat, difference, teams, lines or replay | `show` |
| `set_filter` | keeps some values of a column, or a range of numbers | `column`, `values` or `min` / `max` |
| `clear_filter` | takes one filter away, or all | `column` |
| `draw_area` | draws and names a round area | `name`, `x`, `z`, `radius` |
| `add_chart` | puts a chart at an area | `area`, `by` |
| `compare` | opens [Compare groups](compare-groups.md) with two to six groups | `sides`, `areas` |
| `count` | counts rows, kills, deaths and players in what is shown; split by a column, the names that lead by any of them are always listed | `by`, `where`, `area`, `most` |
| `busiest_places` | finds the places with most rows, kills or deaths of what is shown, and moves the camera to the first | `of`, `where`, `most` |
| `find_standouts` | runs [Find what stands out](insights.md#findings) | |
| `show_finding` | shows one finding with its filters, place and time | `number` |
| `race_corners` | the laps of [Race analysis](race-analysis.md) against each other: time lost or won, braking point and slowest speed at each corner; for one corner also what to do. Only with laps loaded | `corner` |
| `show_corner` | shows one corner in Race analysis | `corner` |
| `load_map` | loads a map kept on this computer; the assistant can only propose it | `map` |

## What every command keeps to

- **Checked first.** The values are checked against a schema and against the loaded data. A column, value, match or place that is not there is refused with what is there; nothing is guessed and nothing runs half.
- **Undo for each step.** What a command changed is noted entry by entry (the filter of one column is an entry). Undoing an earlier step leaves what later steps did, and undoing all of them ends exactly where you were. An area or chart you have changed since stays.
- **No more rights than you.** In a [shared session](multiplayer.md) where the host sets the filters, the commands cannot change them either.
- **Not there on purpose:** deleting work, changing settings, opening files, sending anything.

To add a command, write its entry in [`registry.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/commands/registry.ts), its sentence under `commands.did.` and its test in [`commands.test.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/commands/commands.test.ts).
