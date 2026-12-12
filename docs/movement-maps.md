---
title: Fastest way (movement maps)
parent: Tactics board
nav_order: 2
---

# Fastest way (movement maps)

How long does it take to get from the T spawn to Bombsite A? From that box to mid? On the [tactics board](tactics-board.md), **Fastest way** answers it for a spot you click: what players really did in the replays, and the least time the map itself allows. The whole map is coloured by how long it takes from the start you chose, and the way is drawn on the level.

It needs the level's **movement map** (`<level>.movemap.bin`), which your map tool makes on your own computer from the map and from your replays. Nothing is downloaded and the replays themselves are not needed afterwards. Today the CS2 tool makes them; the other games are planned (see [the design note](movement-maps-design.md)).

## Using it

1. Load the level (from your levels folder, or with your data). Its movement map, when it lies beside the level, is read by itself. Otherwise open **Fastest way** and use **Pick a movement map file…**.
2. **From:** a side's spawn (**T spawn**, **CT spawn**), or **A spot…** and click on the map where to start.
3. **Weapon:** which class of gun the players carried in the replays (**Any weapon**, **Rifle**, **Sniper rifle**, **SMG**, **Pistol only**, **Shotgun**, **Machine gun**). **Knife out** times the map at the fastest anyone runs; off, at the speed with that weapon in hand ([speeds](tactics-speeds.md)). A map of a game without a speed table of its own is timed at the generic speeds, turned into the map's units (its `metresPerUnit`).
4. **Click on the map**, then click where you want to go, as often as you like. **Esc** or **Done clicking** gives the clicks back to the board's tool.

The answer:

- **The big number** from a spawn is the fastest time seen in the replays when enough player-rounds went there (at least 20); otherwise it is the map's estimate, and it says so. From a picked spot it is always the map's time: the replays only time whole call-out places (shown below it), not one spot to another.
- **Replays:** the fastest, the median ("half took longer than"), how many times, and whether the replays are **pro matches** or **public games**. With too few it says how many there were and how many are needed. From a spawn, the times count from the round's start (when the freeze time ends) to the first time a player of that side stood in that spot (squares of 48 units, about 1.2 m). From a spot, they count between the call-out places the two spots lie in, from leaving one to entering the other.
- **The map allows:** the least time along the ways a player can take: walking, crouching under low ceilings, jumping and crouch-jumping onto ledges, dropping down, ladders (from the map's ladder collision), and the moves players were seen to make that the map's shape alone does not show (a jump across a gap, a climb over two boxes).
- **Colour bands:** green is soon, red is late; each band is a few seconds more than the last (the step is shown), so the edge between two bands is everywhere reached at the same time.

## Making movement maps (CS2)

```text
python -m heat3d_cs2 movemap de_x --demos <folder of your demo tables> --source pro
python -m heat3d_cs2 movemap all --demos <folder> --source public
```

The tool reads the map's collision mesh and player clips from your CS2 install (through Source2Viewer, as the `map` verb does; without the game, the level's own collision mesh, clips missing), the spawns from `<map>.layouts.json`, and the demo tables (`demos` output) of that map; it writes `<map>.movemap.bin` beside the level. `--check` prints how close the map's times come to the replays' (below). See the CS2 tool's documentation for the options.

A competitive map with about 20 pro matches (500 rounds) takes 1 to 1.5 minutes on one core (most of it the mesh) and makes a file of about half a megabyte: some 54,000 spots, 2,600 moves seen in the replays.

## How close it is

The tool's `--check` compares the map's times (knife out, 250 units a second) with the fastest the replays show, wherever at least 20 player-rounds went. A ratio is replay fastest over map time: under 1 means players were faster than the map allows, which would mean a way is missing.

One competitive map, about 20 pro matches:

| | spots or pairs | p10 | median | p90 | players more than 10 % faster |
|---|---|---|---|---|---|
| From T spawn | 2,427 | 0.95 | 1.20 | 1.96 | 1.0 % |
| From CT spawn | 2,030 | 1.09 | 1.22 | 2.52 | 0 % |
| Between call-out places | 274 | 0.98 | 1.06 | 1.22 | 0.7 % |

The fastest pros are about a fifth slower than the knife-out minimum: they run with their guns in hand (a rifle is 215 units a second against the knife's 250) and stop to check corners. Where nobody hurried (the right end), the replays' fastest is far above the map's.

## Sample sizes

Every time from the replays carries its n. The rule: the fastest is shown as measured from **20** player-rounds per square (or pair of places) for that side and weapon class, the median from **10**; below that the map's estimate is the headline and the count is shown. With about 20 pro matches of one map, 51 % of the squares players reached have 20 or more (any weapon), rifles 39 %, sniper rifles 10 %, pistols 15-20 %, SMGs 1 %, shotguns and machine guns none (pros rarely buy them): those need public games.

## The file

`<level>.movemap.bin`, version 1 (`src/tactics/movemap/format.ts`, the CS2 tool's `heat3d_cs2/movemap.py`): `H3DMOVE\0`, the version, a JSON header (game, level, grid, movement rules, spawns, what the replays were), then one zlib stream: per grid column the floors in it, per floor its height, a crouch flag and a link byte to each of its eight neighbours (which floor there, and walk, crouch, jump, crouch-jump, drop or hurting drop), links beyond the neighbours (edges two columns away, moves seen in the replays), and the replays' fastest, median and n per square, side and class, and per pair of places. A newer version than the viewer reads is refused with a message. The made-up map in `src/tactics/movemap/fixtures/` is written by the CS2 tool (`tools/movemap_parity.py`); the viewer's tests must compute the tool's numbers on it.
