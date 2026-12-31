---
title: Map side
parent: Getting data in
nav_order: 9
---

# Map side

Many games number a match's teams without regard to the map. In War Thunder, team 1 starts on either side, match by match. A Counter-Strike clan changes ends at half time. World of Warships calls the teams "ally" and "enemy" of whoever recorded the replay. Laid over each other, such matches mix both sides under one number.

So every 3DHeat replay converter writes two more columns on every row, worked out by one rule:

| Column | Values |
|---|---|
| `mapSide` | `1` or `2`: the side of the map the row's team plays in this match, or in this round where the table has rounds. `0`: no side. |
| `mapSideFrom` | `spawn`, `declared` or `unknown` (see below). |

The team column stays as the game gave it, so nothing is lost: filter or group by `mapSide` in Excel, Python or a BI tool and you get the same teams as in 3DHeat.

## The spawn rule (`spawn`)

1. **Parts.** A table's parts are its matches, or each match's rounds where it has a round column (`round`, `roundNumber`, `roundIndex`, `roundNo`) and a match in it has more than one round.
2. **Spawns.** In each part, each person's first row (earliest time) is where they started. Rows of no team (`0`, empty, `none`, `unknown`, `null`, `-1`) and rows without a position do not count. A converter may also leave out rows that are not units, such as shells and grenades. With exactly two teams left, a team's spawn is the median of its people's first east positions and of their first north positions.
3. **The line.** The line from one spawn to the other is held pointing **north**, or **east** where it runs within 22.5 degrees of east and west. The team whose spawn comes first along it is side **1**: the south team, or the west team on a map whose spawns lie east and west. Spawns across a diagonal count as north and south. The other team is side **2**.

East and north are as the viewer shows the map, top view north up.

A converter that knows the map's own spawn line uses it in step 3 instead of the match's. War Thunder takes it from the mission's spawn areas, when the install holds the mission file. Then a match whose players used a team's far spawn points still gets the map's sides.

## Declared sides (`declared`)

Where the game states the side with the team, `mapSide` follows that statement, with the same number in every match:

| Side 1 | Side 2 | Used by |
|---|---|---|
| defence | attack | Rainbow Six Siege, each round |
| blue | red | DCS (Tacview), the coalition's colour |
| Radiant | Dire | Dota 2 |

Counter-Strike's CT and T keep their own `side` column, and `mapSide` there is by spawn, round by round. A map's CT end then has one `mapSide` in every round.

## Unknown (`unknown`)

`mapSide` is `0` for rows of no team, of a third team, and in parts without exactly two teams or without positions.

## In the viewer

The viewer prefers these columns: [Teams list, number teams by map side](teams-list.md#number-teams-by-map-side). For older files without them it works the sides out itself. It uses the same rule, with each map's line taken over all its loaded matches. Teams whose names already say their side (CT and T, attack and defence, red and blue) keep their names.

## For developers

The rule is one Python module, `tools/extractor-kit/mapside.py`, with its tests in `tools/extractor-kit/tests/test_mapside.py`. Each converter keeps an unchanged copy of it. The viewer's side is in `src/data/teamSides.ts` (`columnSides`, `axisOf`), and its test checks that both give the same sides on real-shaped matches.

The native core never works the sides out itself. On a load the core builds, the viewer lines the teams up from its copy of the rows. Where that copy is only a share of them, the core keeps in it the first row of each person in each match and round (`start_rows` in `native/crates/core/src/dataset.rs`, `DatasetBuilt.starts_kept`), so the sides are those of every row. The copy always carries `mapSide` and `mapSideFrom` too. Rows that may lack the first ones - every k-th row loaded, a row filter within the matches, a copy with no room for them - are marked (`Dataset.startsCut`): their sides come from the converter's columns only, and matches without those keep the data's teams. The viewer sends the result to the core: a team map for the chunks it packs, and a side table for heat tiles split by side. The shared vector `native/vectors/teamsides` holds both to the viewer's line-up (`src/data/native/teamSideVectors.test.ts`, `native/crates/core/tests/teamside_vectors.rs`).
