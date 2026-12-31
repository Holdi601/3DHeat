---
title: Vehicle hits over many matches
parent: Replay
nav_order: 5
---

# Vehicle hits over many matches

The **hit analysis** in the **Vehicles** tab loads only the hits on vehicles from thousands of War Thunder matches - or DCS World recordings and IL-2 mission reports, aircraft included ([below](#dcs-world-and-il-2)), or World of Warships replays ([below](#world-of-warships)) - and shows them on one vehicle's armour plates, or as a smooth heatmap painted on its surface. Use it to see where a tank is weak, which shells go through at which angle and speed, and what a penetration usually does there. Hits on players and soldiers have their own analysis: [hits on people](person-hits.md).

## Try it

1. Open the **Vehicles** tab.
2. Open **Hits over many matches** and press **Open the hit analysis**.
3. Press **Folder…** (or **Files…**) and pick your War Thunder `.3dheat` matches. With the [Mass analysis](mass-analysis.md) open, **From Mass analysis** takes its War Thunder matches and its filter.
4. Watch the counts: files read, matches, hits, memory, seconds.
5. Pick a vehicle under **Vehicle hit**. Its plates take the colour of their penetration rate (or of their hits, for a vehicle whose hits have no armour result: DCS World, IL-2); the marks are single hits.
6. Point at a plate to read what struck it. Click a mark for its card; **Open the match at this moment** loads that match at the hit.

```
folder of .3dheat -> hit rows only -> worker (columns, a few dozen bytes a hit)
                                   -> one vehicle -> plates, marks, charts, tables
```

## Hits from all your replays

To build vehicle hit maps from every War Thunder match you have - thousands of them - load only their hits:

1. Press **Open folder…** (in the middle of the empty view, or at the top of **Source**) and pick the folder that holds your converted matches (`.3dheat`; its subfolders are read too).
2. The card asks **What do you want to see?** Pick **Hits on vehicles** and press **Load the hits**. (With a single match, press **Load only a part of it…** first.) (The same: **Vehicles** tab → **Hits over many matches** → **Folder…**.)
3. The Vehicles tab opens and counts the files as it reads them. Only the hits are kept, about 60 bytes each: a match of 17 MB leaves about 100 KB.
4. Pick a vehicle under **Vehicle hit**. Everything else on this page works the same on all of them.
5. The next time, files read before come from the browser's cache: only new matches are read.

If memory fills up before the last file, the panel says how many matches were not read and asks **Keep only the vehicles you want?** Tick them and press **Read again with only these**.

Each file is read in one go: on a network drive (a NAS) opening a file is the slow part, and a match read in its parts opened it some 70 times. A NAS that is busy (a backup, another copy) is still the limit for the first load; copying the folder to this computer once makes it many times faster.

Measured on one PC (real GPU) with `tools/smoke-vehicle-hits.mjs`: 17,600 War Thunder matches gave 15.5 million hits in 1.2 to 1.5 GB of the browser's memory, loaded in about 4 minutes from a local disk (most of them from the cache), the browser using 4.2 to 4.9 GB at its peak. Frames stayed at 18 ms (p99) while loading and filtering; only the pick itself holds the page for about a second while the browser lists the 17,600 files. Read fresh from a local disk, one worker reads about two matches a second. `src/vehicle/mass/scanReal.test.ts` runs the same reading over a list of your own files, without a browser.

## What is loaded

Only the rows that are hits or that follow a hit are read: the `shot` rows, deaths, fires lit (`fire_on`) and modules lost (`module_destroyed`), with only the columns the analysis uses. With **Turret pose at each hit** on, the victims' own samples are read for their turret yaw and gun elevation as well (two more columns), so a hit on a turned turret lands on its plate at rest. Everything else in the files is never decoded into rows.

Each hit is kept as columns of small numbers and dictionary codes (about 60 bytes a hit): the vehicle hit and the shooter's vehicle, players, sides, the part struck, the point and the shell's way in the vehicle's frame, the turret pose, distance, height difference, calibre, shell type and name, the result, what followed, and the match (map, mode, start, game version, converter version, who won).

- The hits of each file are kept in the browser's cache by the file's name, size and time: a second load of the same files reads no table.
- The load stops at the memory ceiling, says how many files it left unread, and offers to read them all again keeping only the vehicles you tick ([above](#hits-from-all-your-replays)). The panel names the ceiling under the counts (*Room for hits*): in a browser half the RAM budget the viewer detects, at most 3.5 GB (the tab's share); in the native app this computer's memory ([below](#in-the-app)).
- In the native app the core reads the files (the same Parquet reader the normal load uses); in a browser the viewer reads them in a pool of workers.

### In the app

In the native app the hits are not kept in the page: the app's core holds them, so a load is limited by this computer's memory (what is free when the load starts, less a reserve of 5 % of installed memory, 2 to 4 GB), not by the page's (a browser tab's workers share one 4 GB heap, which ended a load at about 50 million hits). The page keeps only the short lists the hits' codes point into (vehicles, players, shells, matches) and, once a vehicle is picked, that vehicle's hits, read from the core in pages; every plate, chart, comparison, mark and hit card is worked out over them by the same code as in a browser, so the answers are the same (`src/vehicle/mass/coreHits.test.ts`, with the core held to the same answers by `native/crates/core/tests/hit_vectors.rs`). The counts the panel lists (vehicles, shells, maps, sides) come from the core. The core also refuses hits when free memory would fall under its reserve: the load then stops as at the ceiling. An app whose core cannot hold hits (an older one) keeps them in the page, within the tab's 3.5 GB, and says so.

The core keeps 72 bytes a hit and grows by fixed parts, never by doubling: 100 million synthetic hits took 6.8 GB, went in in 17 s, counted in under a second, and one vehicle's 125,000 hits were paged out in 0.4 s (`native/crates/core/tests/hit_scale.rs`, run by hand).

A vehicle with very many hits (millions) is still read whole into the page when picked, about 110 bytes a hit with its plates: the analysis of one vehicle stays in the page.

## Where each value comes from

Every value says where it came from: **recorded** (in the replay), **derived** (worked out from what it recorded) or **ballistic estimate**.

| Value | Source |
|---|---|
| Hit point, part struck | recorded (`hitLocalX/Y/Z`, `hitPart`) |
| Shell's way in the vehicle's frame | recorded (`hitDirX/Y/Z`) |
| Result: did not go through, went through, critical, killed | recorded (`hitOutcome`); ricochet is not in the data |
| Distance | derived: from the shooter's position at the hit to the hit point |
| Impact angle | derived: between the recorded shell's way and the plate's normal at the hit point, on the model pack's plate, the turret pose applied. Hits without a recorded way have no point either, so no plate angle |
| Armour along the way | derived: the plate's thickness over the cosine of the impact angle (capped at 85 degrees) |
| Descent | recorded where the shell's way is (in the vehicle's frame), else the ballistic arc's |
| Impact speed | recorded where the game sent it (`shellSpeed`: mostly the hits that went through, a small share of all). For the other hits an estimate: the shell's muzzle speed (your install's range catalogue, else its kind's) less the drag over the distance. The line above the charts says how many speeds are recorded, and a picked hit says which of the two it shows |
| Lethal, killing shot | derived: the vehicle died within 2.5 s by the hit's shooter (the last such hit is the killing shot), or the hit's own result says killed |
| Fire | derived: a fire listed on the vehicle within 0.12 s of the hit; its part names the component (engine, transmission, fuel tank) |
| Module destroyed | recorded where the hit's row says a part was knocked out; else derived: a module lost within 0.6 s of the hit |
| Crew and parts (driver, gunner, engine, tracks, gun breech, ammunition ...) | recorded, for the vehicles whose parts the replay follows: nearly every player's in a server replay, only your own in a replay your game saved. The table must come from the newest converter; older ones name parts for few hits, and need the replay converted again. For all other hits the viewer says *not known*, and the shares "hurt the crew" and "hit ammunition" count only the hits whose damage is known |

### The ballistic estimate

A shell is a point mass under gravity and quadratic drag. Flat fire (darts, tank guns over a few kilometres) has a closed form that is exact while the path stays shallow; a slow shell (a howitzer's, a mortar's, low-velocity HE or HEAT) is integrated step by step, and the launch elevation found that carries it to the hit point - the low arc, or the high one for indirect fire or where the low arc cannot reach. Guided missiles and rockets get no estimate.

## DCS World and IL-2

The same analysis reads a DCS World recording converted by the Tacview converter (`.3dheat`, [hits the converter works out](tacview-acmi.md#hits-the-converter-works-out)), IL-2 Sturmovik mission reports (`missionReport(<date>)[<n>].txt`, written by a server or the game with `mission_text_log = 1` in its `startup.cfg`; the pieces of one mission are read as one) and the Tacview recordings IL-2 writes itself (`tacviewrecord = 1` in `startup.cfg`, files in `data\Tracks`), converted like a DCS World one. IL-2's tanks (Tank Crew and the AI's) are read the same way, as targets and as shooters: a tank gun's round by its object name (`SHELL_GER_75_CV` 75 mm APHE, `_HV` APCR, `_HT` HEAT, `_HE` HE). Aircraft are vehicles like any other: a model without armour plates shows its outer surface instead, an aircraft's cut into nose, fuselage, wings and tail, so hits on its parts can be told apart.

| Value | DCS World (Tacview recording) | IL-2 (mission report) |
|---|---|---|
| Weapon, shooter, unit hit | recorded: the weapon object's name; launcher and unit worked out by the converter | recorded (`AMMO`, `AID`, `TID`) |
| Calibre, type | derived from the weapon's name (a shell's id holds its calibre and type; missiles, rockets and bombs by public figures: the type by seeker and role, the calibre as the nominal body diameter, `AIM_120C` 178 mm, `Mk_82` 273 mm; `supply.shells.N` are the F-4E's 20 mm M61A1 rounds, belt slot not known) | derived from the game's object name (`BULLET_GER_7-92x57_AP`: 7.92 mm, AP; `SHELL_GER_75_CV`: 75 mm, APHE; `RKT_RUS_RBS82`: 82 mm; `BOMB_GER_SC250`: 368 mm body); the same names in IL-2's own Tacview recordings |
| Hit point | estimate: where the weapon's path passed nearest the unit, put on the model where its way in enters it | unknown: the report has none |
| Way in, impact angle | derived from the weapon's and the unit's motion and attitude; the angle against the model's surface | unknown |
| Impact speed | derived: the weapon's speed over its last samples | ballistic estimate where a distance is known, else unknown |
| Distance | derived: from where the weapon was first seen (its launch) to the hit | derived where both places were written within half a second of the hit, else unknown |
| Damage | not in the recording | recorded: the share of the unit's strength each hit took (`DMG`) |
| Lethal, killing shot | derived: the unit's death the converter worked out, by the hit's shooter | recorded kills (`AType:3`), tied to the shooter's last hit |
| Result | `kill` on the killing shot (derived from the death); every other hit unknown. Neither game records whether a hit went through, so the penetration rate leaves these kills out and stays empty | the same |
| Crew | a bail-out: an ejection from the unit after a hit (derived) | the pilot or a gunner hit, a crew member killed (hits and kills on the aircraft's bots), a bail-out; a tank's (Tank Crew) driver, commander, gunner, loader and radio operator / machine gunner the same way (`BotTank<tank>_Driver`...) |
| Fire, modules, the part struck | not in the recording; the plate under the estimated point stands for the part | not in the report |

An IL-2 aircraft's plates are the game's damage-model pieces; their part numbers name the region on the plate card (`Cf.10200`: fuselage 1, bottom; `Ailer_L.12240`: left aileron; `14143`: engine 1).

With no armour result on any of a vehicle's hits, **Colour the plates by** starts at **Hits** instead of the penetration rate (the choice you make stays).

A DCS World recording converted before the geometry columns gives the weapon, the shooter, the unit and the kills only; convert it again for the point, the way in, the speed and the distance. The DCS shells' muzzle speeds of your installation's range catalogue (`heat3d-dcs-maps ranges`) are used where a hit has no speed of its own.

## World of Warships

Converted World of Warships matches (heat3d-wows 0.11 or newer) give one hit per shell that struck a ship, with the point on the hull (in the ship's own frame: forward, up, starboard) and what the shell did. The hull has no armour plates here: the ship's own model takes their place, in three parts by its length (bow, midship, stern), and the surface heat is painted on it.

| In the replay | Here |
|---|---|
| Penetration | Went through |
| Citadel penetration | Critical |
| Over-penetration | Went through |
| Ricochet, shatter | Did not go through |
| HE burst, torpedo, an unknown hit | Hit, its armour result unknown |
| The shell's own damage, when the game booked it alone | Damage, as a share of the ship's hit points |

Shells into the water are left out. A damage number the game booked for several shells at once is not given to any of them.

## The view

| Control | What it does |
|---|---|
| **Vehicle hit** | The vehicle shown, most hit first |
| **This model / Same vehicle / Family** | One vehicle id; every id of the same real vehicle; its whole family (T-72, Leopard 2...) drawn on this model's plates by plate name |
| **Colour the plates by** | Penetration rate (diverging: blue below the vehicle's own rate or 50 %, red above; the default where the hits have armour results), hits (the default where none has), penetrations that killed, lit a fire, hurt the crew, reached the ammunition, median angle, median speed (one hue, darker is less). Plates with fewer hits than **Fewest hits for a colour** stay dark grey |
| **Colour the marks by** | The result, or one effect (amber: the hit did it). Marks are sized by calibre; an even sample when there are more than **Marks drawn** |
| **Plate** | What struck the plate under the pointer: hits, penetration rate with its 95 % Wilson interval, impact speed and angle (mean, median), armour along the way, distance, calibres, and of the penetrations how many killed, lit a fire, reached the ammunition, hurt the crew, destroyed a module |
| **Compare** | Split the hits in two, A and B: the side of the vehicle hit, game version, converter version, shell kind or type, won or lost, map, mode. The plates show A's penetration rate minus B's; the plate card says both with a z score |
| **Charts** | Penetration rate over the impact angle, speed or distance (a line a shell kind or type), hits over the calibre (stacked by result). A plate picked or pointed at gives its own charts; a click on a bin filters to it |
| **Who and what** | The shooters' vehicles, shells and shell kinds: hits, penetration rate, kills, fires, median distance. A click filters to the row |

## Heat on the surface

**Heat on the surface** paints the hits onto the vehicle's own surface as a smooth heatmap, where it was hit most, in the model's own frame (a turned turret's hits land on the turret at rest, see **Turret pose at each hit**).

| Control | What it does |
|---|---|
| **Heat / Plates** | The heat painted on the surface, or each plate in one colour (**Plate colours and marks**) |
| **Show** | Hits, hits that went through, the went-through rate, kills (the hit killed or was the killing shot), damage (per cent of the unit's strength, where the game records it) |
| **Spread** | How far one hit spreads, in cm (automatic: about 1 % of the vehicle's size, 3 to 50 cm). The heat is a density: hits per m² over that spread, so a small and a large plate compare fairly |
| **Legend** | The colour scale with its ends in the value's unit (per m², per cent), the hits on the surface and beside it, the spread |
| **Compare two filter sets** | A second filter set B (a copy of A to begin with). **A**, **B** or **A − B**: red where more of A's hits struck, blue where more of B's, each as a share of its own hits (per cent per m²), so sets of different sizes compare fairly; for the rate, A's rate minus B's. **The filters below change** picks the set the filters edit |
| **Hit marks** | A small disc where each hit struck, as big as its shell's calibre, on top of the heat |

The colours run to the heat that a small part of the hit surface reaches, by area: a hundred hits on one bolt do not hide the single hits elsewhere. The heat follows every filter at once. A rate needs at least **Fewest hits for a colour** hits with a result near a place; with fewer it stays grey.

How it is made (`src/vehicle/mass/heat.ts`): the plates are cut into small triangles (down to half the spread, only near hits, at most 80,000), each hit is added to the corners within three spreads on the side it struck (a hit on the front does not warm the back of a thin plate), weighed by a bell curve over the distance. 100,000 hits take well under a second in the worker; the page gets one finished mesh.

## In a session

In a [session](multiplayer.md) the host's hit analysis is shared: when the host opens it, each member gets the shown vehicle's hits (one file of about 60 bytes a hit, checked by its hash) and the same vehicle, grouping, filters, both filter sets, heat value, spread and marks. A change by anyone reaches everyone; each member keeps their own camera unless they follow someone. The members need no matches of their own. When the host closes the hit analysis, the members' closes too.

## Filters

Every filter applies to the heat, plates, marks, charts and tables at once: distance, result, shell type, shell, calibre (a range, or the calibres ticked), impact angle, armour along the way, damage, impact speed, descent, what the hit did (all of the effects ticked), the shooter's vehicle, class and nation, players or AI shooting, map, mode, one match, the time in the match, battle rating (the vehicle hit's, for the match's difficulty), dates, game version, converter version, won or lost (the side of the vehicle hit), a shooter or a victim by player name, and one plate.

### Sliders with two ends

Distance, calibre, impact angle, armour along the way, damage, impact speed, descent and time are sliders with two handles. A slider is there when the shown vehicle's hits have that number.

1. Look at the bars above the slider: how many of this vehicle's hits lie where. The slider runs from its smallest value to its largest.
2. Drag the left handle for the smallest value, the right one for the largest. The heat follows while you drag.
3. Drag the bar between the handles to move the whole range, keeping its width.
4. Or type both ends into the boxes. With a handle focused, the arrow keys move it.
5. **Full range** takes the filter off.

Distances are in metres, for ships and aircraft (or where a vehicle was hit from more than 6 km) in kilometres.

Hits whose file does not tell the number are counted under the slider. They are shown until the range is narrowed; then they are left out, unless you tick **Also the ... hits where it is not known**. The count under **Vehicle hit** is always the hits that pass.

With two filter sets, each has its own ranges. In a session the ranges are shared like every other filter.

### Where the distance comes from

| Game | Distance |
|---|---|
| War Thunder | derived: from the shooter's place to the hit point, both at the hit |
| World of Warships | derived: a shell's hit does not name its shot, so it is matched to the shot of the same player and calibre whose flight time fits and that was aimed nearest (at most 2 km off); from that gun's place to the hit. None fits: unknown (about a third of the hits) |
| DCS World | derived: from where the weapon was first seen (its launch) to the hit |
| IL-2 | derived where the report has both places within half a second of the hit; else unknown |

## Speed

Everything is counted in a worker; the page gets the painted surface, the marks, each plate's numbers and the charts. The surface goes to the GPU once and stays there: a frame only draws it, so the number of hits does not change the frame time. While a slider is held, the heat is worked out on a coarser surface (10,000 triangles) and sent in one piece, without the charts and plate numbers; letting go works out all of it.

`node tools/probe-vehicle-heat.mjs --strict` measures it with made-up hits on one tank and fails when a frame, a filter's answer or a dragged slider is too slow. In the desktop app, on this project's test machine (RTX 5080, no game running, optimised build), page frame times over 8 s with the turntable turning:

| Hits on the vehicle | Frames p50 / p99 / longest | A filter shown after | Distance slider dragged: frames | The heat follows |
|---|---|---|---|---|
| 1,330 | 16.7 / 17.5 / 26.1 ms | 41 ms | 16.7 / 20.3 / 20.4 ms | 15 times a second |
| 10,000 | 16.7 / 18.3 / 25.0 ms | 38 ms | 16.7 / 20.2 / 20.5 ms | 15 times a second |
| 100,000 | 16.7 / 17.9 / 23.1 ms | 87 ms | 16.7 / 19.7 / 21.1 ms | 15 times a second |

`node tools/probe-vehicle-session.mjs` measures the tab as it is used, with matches of your own: one match playing underneath, paused, a session hosted with a member who joins and downloads, many matches loaded, a filter dragged in each. With 32 War Thunder matches loaded (8 million rows, 33,692 hits) and playing: 16.7 / 18.7 / 21.7 ms, dragged 16.6 / 20.9 / 22.4 ms.

A loaded match's own hits (without the hit analysis) are shown by the page itself, as heat on the surface or, with **Armour plates** ticked, as plates coloured by their hits. Its surface is cut finer where the hits are, so the heat is round on a large flat side too. What that takes - the vehicle's fine surface, where each hit lies on it, the heat - is made once per vehicle and filter, a small part a frame, and never again while nothing changes; the armour plates take their colours from the counts and need no heat. `node tools/probe-vehicle-frames.mjs --strict` checks it with a made-up match each of War Thunder, World of Warships and World of Tanks, three vehicles each, their turrets turning (or with matches of your own: `--files`): it fails when the heat is made while a vehicle is only looked at, or a frame takes too long.

`node tools/smoke-vehicle-hits.mjs` loads made-up matches through the panel, sets filters and a comparison, opens a mark's card and measures the frame times meanwhile (`VHITS_SET=<folder>` or `VHITS_LIST=<file>` for a local set of your own).

Loading, measured on this project's test machine while other heavy jobs kept every core busy (real GPU, dev build):

| What | Result |
|---|---|
| 200 War Thunder ground matches read over the network | 259,000 hits in 20 MB, 301 s (64 million rows in the files; 2 files being rewritten at the time failed) |
| Frames while they loaded | p50 17.4 ms, p99 18.4 ms, one frame of 153 ms over 17,600 |
| A vehicle shown (5,178 hits, 34 plates, 1,500 marks) | answered in 27 ms |
| Seven filter and comparison changes | answered in 70 to 110 ms; frames p99 34 ms |
| The same three matches again (from the cache) | 2.0 s against 3.8 s |

## Dashboards

The hit analysis is a source of the [dashboards](dashboards.md): **Vehicle hits (many matches)**, the shown vehicle's hits that pass the panel's filters, one row a hit (an even sample past 400,000), with the fields `vehicle`, `attacker`, `attacker class`, `attacker nation`, `shell type`, `shell`, `shell kind`, `result`, `plate`, `map`, `mode`, `version`, `converter`, `shooter` and the numbers `angle`, `speed`, `descent`, `distance`, `effMm`, `calibre`, `damage` (per cent of the unit's strength, IL-2), `penetrated` (1, 0, or empty when the result is not known), `won` and one 0/1 column per effect (`lethal`, `killingShot`, `fire`, `crew`, `ammo`, `module`...).

Four starter dashboards (in the Vehicles tab's dashboard templates):

| Dashboard | What |
|---|---|
| **Threats to this vehicle** | hits, penetration rate, killing shots, median distance; the shooters' vehicles with hits, penetration rate, kills, crew hurt and fires; penetration rate by shell kind; killing shots by shell; distances |
| **Weak spots** | penetration rate by plate; each plate's hits, penetration rate, lethal, fire and ammunition shares and armour along the way |
| **Angles** | impact angle and armour along the way by result; the shells that still go through at 60 degrees or more, and where |
| **My shots** | pick yourself as the shooter: the enemies you hit, how often you went through, and which plates |

On those dashboards the rates are per hit (the share of all hits on the bar) with their 95 % Wilson interval, faint below five hits; the panel's plate card gives the penetration rate of the hits with a known result.

The link goes both ways: the starter dashboards drive the view, so picking a plate, a shooter's vehicle, a shell or a shell type there filters the plates and marks in the 3D view; a plate picked in the view (**Keep this plate picked**) filters the open dashboard.

## For developers

| File | What |
|---|---|
| `src/vehicle/mass/types.ts` | The hit columns, results, effect bits, value sources |
| `src/vehicle/mass/scan.ts` | One file's hits: the row filter, the columns, effects tied by life and time, the turret pose; War Thunder's `shot` rows and World of Warships' `impact` rows |
| `src/vehicle/mass/scanAcmi.ts`, `il2Report.ts` | A DCS World recording's hits (the converter's hit rows), an IL-2 mission report's |
| `src/vehicle/mass/ammo.ts` | A DCS World or IL-2 weapon's calibre, type and kind from its name |
| `src/vehicle/mass/ballistics.ts` | Flat fire in closed form, the integrated arc, the flight cache |
| `src/vehicle/mass/geometry.ts` | Plate normal, impact angle, armour along the way, the rest pose of a direction |
| `src/vehicle/mass/store.ts` | The worker's columns and dictionaries, the flights, each model's plates per hit |
| `src/vehicle/mass/analyze.ts` | Filters, plate statistics, colours, charts, top lists |
| `src/vehicle/mass/hitWorker.ts`, `scanWorker.ts` | The analysis worker and its pool of readers (with the cache) |
| `src/vehicle/mass/client.ts` | The page's side: load, catalogue entries, plates, views, colours, marks, the heat mesh, the session's side |
| `src/vehicle/mass/heat.ts` | The surface heat: the cut surface, the splat, values, scale, the mesh |
| `src/vehicle/mass/hitPack.ts` | One vehicle's hits as one file (a session shares it) |
| `src/vehicle/mass/sessionHits.ts` | The session's view slice `hits` and the shared pack |
| `src/vehicle/gpuMeshes.ts` | The surface as a mesh the GPU keeps, the marks as instances of one disc |
| `src/vehicle/mass/dashSource.ts` | The dashboards' source, the four starter dashboards, the link with the 3D model |
| `src/ui/vehicle/HitMassPanel.tsx` | The panel |

The War Thunder shell's world direction is the one converter field still missing for this analysis; it is listed in the converter's own notes as a proposal.
