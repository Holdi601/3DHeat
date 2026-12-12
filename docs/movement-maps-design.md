---
title: Movement maps for other games
parent: Fastest way (movement maps)
grand_parent: Tactics board
nav_order: 1
---

# Movement maps for other games (design note)

[Fastest way](movement-maps.md) works for CS2 today. This note says how the same file and the same board feature reach the other games, what each needs, and how many replays make the times trustworthy.

## The rule for sample sizes

The replays are the core: a time from the replays is shown as measured only with enough behind it, per spot (or pair of places) **and** per class, vehicle or hero:

- **fastest**: at least **20** runs (player-rounds, or vehicle lives) through the spot. The fastest of n runs sits near the 1/(n+1) quantile of how long people take; from 20 on it moves little when more come in.
- **median**: at least **10** runs.
- Below that the map's estimate (geometry and movement rules) is the headline, labelled *estimate*, with the n shown.
- Every time says where it came from: **pro** (tournament demos) or **public** games.

A spot is a square of about 1.2 m for infantry; vehicles get coarser squares (5-10 m), since a tank's line is not repeated to the metre.

## What each game needs

| Game | Replay source | Needed for stable times | Geometry | Movement physics |
|---|---|---|---|---|
| CS2 | pro demos, public matchmaking demos | about 20 pro matches a map cover half the squares players reach (any weapon), rifles 40 %, sniper rifles 10 %, pistols 15-20 %; SMGs, shotguns and machine guns need public games (eco rounds) | collision mesh + player clips (done) | done: step 18, jump 56, crouch-jump 64, crouch 54, drops, measured moves |
| War Thunder (ground) | server replays | 20 lives per vehicle class (light, medium, heavy, SPAA, tank destroyer) per 10 m square on the used routes; per single vehicle only for the most played | level heightmap + objects (map tool) | per vehicle top speed forward/back, acceleration, turn rate and radius, slope limit (from the game's vehicle files) |
| DCS / Tacview | ACMI recordings | air: 20 sorties per type over a 1 km square per altitude band | terrain tiles (map tool) | climb, turn and acceleration per aircraft (energy, not a grid): see below |
| Valorant | local replays only | - | map tool not written | per agent speeds and abilities (dash, teleport) |
| R6 Siege | match replays | 20 rounds per operator speed class (1/2/3 speed) per square | map tool (levels) | vault and rappel links; destructible walls change the graph per round |
| Battlefield, Squad, Arma | server demos (Squad), mission recordings (Arma) | per class and per vehicle type, 20 runs per 5 m (infantry) / 10 m (vehicles) square | map tools exist | infantry: stance speeds, vault/climb heights; vehicles as War Thunder |
| Dota 2 | match replays | per hero, 20 runs per lane square | dota map (done) | per hero move speed, items (boots), blink/teleport as links |


## How a game plugs in

1. **The graph.** The same file (`<level>.movemap.bin`, version 1): columns over the level, floors in each, links to the neighbours by kind. The CS2 baker (`heat3d_cs2/movemap.py: bake`) takes triangles in the level's frame and a `Rules` (step, jump, crouch, stand, drops, walkable slope, cell) and is game-agnostic: another infantry game calls it with its own rules and mesh. Heightmap games sample the heightmap into the same columns (one floor each, plus bridges and buildings from the placed objects).
2. **Ladders** where the game marks them in its collision (CS2: the physics group with surface `ladder`) link the floor at the foot to the floor at the top (`ladder_links`, kind 8).
3. **Moves seen in replays** become links where the mesh alone has none (`observed_links`): a jump across a gap, a vault, a slide; boosts by a team-mate (too high or too quick for one player) never do.
4. **What players did** (`observe`): per square, side or team, and class: first arrival from the start, fastest, median, n; per pair of call-out places or named areas: transits. Classes are the game's: weapon class (CS2), operator speed (R6), hero (Dota), vehicle class or vehicle (War Thunder), aircraft type (DCS).
5. **The viewer** needs nothing per game beyond its class names: the board's Fastest way reads any movement map.

## Vehicles: inertia

A tank cannot turn on the spot at full speed and needs time to reach its top speed, so its time along a path depends on the path's curves, not only on its length. For ground vehicles the graph stays the same, and the time along it becomes a state search: each step keeps (spot, heading in 16 directions, speed band), turning costs by the vehicle's turn rate at that speed, speeding up and slowing down by its acceleration and braking, slopes by its power to weight. The file gains a `vehicles` section (per vehicle class: top speed, reverse, acceleration, braking, turn rate at standstill and at speed, slope limit), and the viewer's router expands each spot by heading and speed only near the asked path (a few thousand states, not the whole map). War Thunder comes first: its replays give the same observed layer per vehicle class to check the model against, as the CS2 check does for players.

Aircraft are not a ground graph: the fastest way is an energy problem (climb, dive, turn). For DCS the observed layer alone (first arrival per type and altitude band from the airfield or spawn) is the first step; a physics estimate follows from the aircraft's climb and turn tables.

## Deploy and fire times

"How soon can a smoke land on that spot" is the arrival time at the throwing spot plus the throw's flight time ([throws](tactics-board.md)): the board has both. The CS2 demos also give the first time each grenade type landed in each square per side (the same observed layer, keyed by grenade type instead of class) - the next addition to the CS2 file (version 2).
