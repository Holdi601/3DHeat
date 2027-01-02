---
title: Match replay
parent: Replay
nav_order: 1
has_children: true
---

# Match replay

The replay is a film of the match with every player drawn as the thing they drove. Use it to watch a fight again, follow one unit and see who hit whom.

Shots, hits, fires and wrecks are drawn on the units and objectives on the level. Cameras, labels and a tactical display help you read the fight. Do you know Tacview? [Tacview parity](tacview-parity.md) shows where each of its tools is.

![Figure replay of the tank demo: tanks as their own figures, with name, vehicle and speed labels](assets/img/en/replay-overview.webp)

## Start a replay

1. Load a recording with **Source → Files…** or by dropping it on the Source panel (any table with a **person** and a **time** column, a Tacview file, a converted replay, a [`.3dheat`](container.md) match). See [Getting data in](getting-data-in.md).
2. Open the **Match** tab and pick **Figure replay**, or pick **Figure overlay** in the Heatmap tab's mode bar.
3. Under **Matches in the replay** pick one match, all at once, or several.
4. Press **Play** on the timeline (or `K`). Drag the timeline to jump.

### Rounds

A match with rounds (Counter-Strike 2, Rainbow Six Siege, Valorant and any other data with a round number) is played one round at a time. The rounds stand over the time bar, always in sight in the Match tab:

- **The strip** has one box per round; click one to play it. The round played is outlined. A box is tinted and underlined in the colour of the side that won it, and its icon says how it ended: eliminated, bomb exploded, bomb defused, time ran out. A line between two boxes is where the teams change sides; a yellow one is where overtime starts. What the data does not say is left out.
- **Point at a box** for its score, the winner, how it ended, the bomb site, the first kill, and the kills and deaths of the player you follow (or selected) in that round.
- **Beside Play**: the round before (`9`), the next round (`0`), and this round once more from its start (`Shift+Home`). `Shift+Page Up` and `Shift+Page Down` still work.
- **At the end of a round**: *At end: next round* (as it comes), *At end: repeat*, or *At end: stop*.
- **Skip preparation** starts every round at the action: after Counter-Strike's freeze time, after Siege's drone phase. Off as it comes, so you see the full round with its drones; click it again to get them back.
- **Whole match** stretches the time bar over the whole match, with a tick where each round starts. Otherwise the bar is the round played. Its marks: grey kills, blue the kills and deaths of the player you follow, yellow a bomb planted, green defused, orange exploded, red bookmarks. Click a mark to go there.

Changing the round keeps the camera, the player followed, the speed, and playing or paused. The three choices are remembered. With several matches loaded, the list at the left picks the match and the strip shows that match's rounds. In a [multiplayer session](multiplayer.md) everyone is in the same round at the same time.

Figures replace boxes for every unit whose name or type is known (see [Figures](figures.md)). Data with no name or type column is drawn as soldiers.

![The Match tab: the matches picker, the Figures section, the camera views, Play and the event list](assets/img/en/match-replay-tab.webp)

## Figures

![A burning tank in the orbit camera, with the shot that hit it](assets/img/en/replay-tanks.webp)

| Setting (section **Figures**) | Default | What it does |
|---|---|---|
| **Figures instead of boxes** | on | Off draws plain boxes. |
| **Figure size** (times true size) | 1 | 1 is real size; 0.25 to 20 times (log scale). Larger helps from far away. |
| **Smallest figure on screen** | 36 px | Far-off figures grow to stay this long, 0 to 200 px; 0 keeps true size. |
| **At a distance**: Figure, Arrow, Symbol | Figure | What a far unit becomes. |
| **Symbols** | NATO (APP-6) | NATO (APP-6), Russian tactical signs, **Game map** icons, or **Shape only (colour-blind safe)**. |
| **Symbol size**, **My side**, **Hostile / Neutral**, **Heading ticks** | 28 px (12 to 64), automatic, hostile, on | How symbols look and which side is friendly. |
| **Drop lines** | on | A line from each unit straight down to the ground, so heights read in 3D. |
| **Drop lines and labels on weapons** | off | Lines to the ground and labels on missiles and bombs. |
| **Fires on units** | on | Flames from the moment a unit catches fire until it is put out. Flooding (`flood_on` / `flood_off`, World of Warships) is drawn apart, as blue-white water spraying at the waterline with foam, a blue glow far off: damage over time never looks like a fire or a shell's impact. Each fire and each flood is its own: a ship burning in two zones and flooding in a third shows two fires and a flood, each for exactly as long as it lasted, on its part (where the hit that set it struck, else its zone's stretch of the hull: World of Warships numbers its zones, zone 1 drawn forward and the last aft, the rest evenly between). The legend under the switch gives fire's and flooding's colours (the same as the damage overview's) and how many burn now; a unit's card says what burns on it now, for example *2 fires (zone 1, zone 4) · 1 flood (zone 2)*. Fire and flooding damage is summed apart from hits in the [damage overview](damage-overview.md). |
| **Hits on units** | on | Marks where shots struck (below). **Hits stay**: 1 to 300 seconds, or **Whole life**. **Floating markers**: marks drawn above the surface. **Hit mark size**: your own size for the marks, 0.25x to 20x the calibre (default 1x); only for you. |
| **Aim and turret lines** | off | Dashed: where the player looks; solid: where the gun points. |
| **Buildings** | solid | Solid or see-through buildings, when the level paints them. |
| **Roofs** | open | On an indoor level drawn see-through (Rainbow Six Siege, Deadlock). *Open*: the level is not drawn above the head of someone standing on the highest floor much used, so you look into the rooms from above; following someone, it is open down to the floor they are on. From above it is drawn as a plan: walls solid and dark, floors light, deeper floors dimmer, the surroundings faded; only a wall's inside where it is cut is black, so a sheet seen from behind (a leaf, a planter, a trailer's roof) is shaded as its front. People behind walls and floors show as shapes in their team's colour. *Closed*: the whole level, and people only where they are in sight. A [slice](slice.md) you set yourself takes its place; nothing is opened in the cockpit view, where you see what the player saw. Go down into the building with the camera and the level closes and its walls turn solid, so a room looks like a room, holes in its walls are open and people behind walls show as shapes; go back up and it opens again. The same holds wherever you stand beside someone at their height, on a roof or a balcony too: what is under their feet is whole. A level you made more solid yourself, or gave its texture, keeps your look. |
| **In front of the unit you follow** | cut away | *Cut away*: trees, walls, houses and hills between the camera and the unit you follow are not drawn, in a circle about it, in every game, from every side and in the parallel views (straight down on a wood) too. *Leave*: everything stays, also what hides the unit. |

### Out of sight (fog of war)

A unit the recording lost sight of - no samples of it for a while, or after its last position only its shots and the hits on it (a World of Warships ship firing from out of view) - is handled by **Out of sight** in the figures' settings, in every game:

- **Fade**: it fades out where it was last seen and is drawn again where it is seen next, at once - never slid over from the old place along a path the data does not have, and never turned round on the way.
- **Last known** (default): as Fade, and a dashed ring in its side's colour stays where it was last seen, with an arrow the way it was heading, fainter over 90 s and kept faint until it is seen again. A person on foot gets a ring of a person's size. The dead, and people last seen in a round that is over, leave none.
- **Keep**: units stay drawn through gaps in their samples, moved along the curve between them (the behaviour before 2026-12-20).

The samples either side of a gap always count as real updates, so a unit going straight at an even speed into a gap fades out where it really was last seen, not seconds earlier. Session members see the marks from their own camera.

### Symbols at a distance

When a unit would be smaller than **Smallest figure on screen**, it can become a symbol that stays readable. The shape tells the kind (for example a rounded box with a track mark for armour); the colour tells the side. Open the **Symbols** menu to change the style.

![The same six units as NATO symbols, Russian tactical signs, game map icons and shapes only](assets/img/en/match-replay-symbols-styles.webp)

### Hit marks, wrecks and fires

- **Hit marks** sit on the surface the shot met. Each hole is the round's own calibre at the unit's true scale, whatever size the figure is drawn at (the figure-size setting, the least length on screen, a model pack's figure or a stand-in), so everyone in a session sees the same mark for the same data; only your own **Hit mark size** scales it, and the legend says by how much. Where the data gives no calibre, the tip says *not known* and the mark is drawn at a typical one: 20 mm on aircraft, 75 mm on ground units, 127 mm on ships, 9 mm on people. On a person a mark goes with the arm or leg it is on, also in large crowds. Where a recording names only the part of the body that was hit (Counter-Strike's hit groups, some of Ready or Not's impacts), the mark is on the middle of that part and its tip says so. Their look tells what happened: a hole (got through), a bright splash (did not get through), a gouge (glanced off), a soot star (explosive round). A coloured ring says what it did: killing shot, module destroyed, critical, severe, damage, no damage, hit. Hover a mark for the round's name.
- A destroyed unit is drawn **charred** as a wreck from its death until it respawns or is removed; its symbol is crossed out.
- Somebody who died on foot **lies where they fell**, also where the recording writes nothing more of them: until the round is over, and in games without rounds (Dota 2, Deadlock) for five seconds.
- **Fires** burn on a unit from the moment it catches fire until it is put out.
- **Turrets** turn to where the data says the gun points (or, without that, where the player looks). A ship's turrets each turn on their own (World of Warships, heat3d-wows 0.11 on): every main and secondary turret by its own `turret` rows, from the way it rests (an after turret rests facing aft), its guns raised as the rows say; a turret the rows say nothing of stays as built. A gun that fires (`gunfire` rows) flashes at the muzzle of the turret that fired, where that turret points it then; a hit mark on a turret turns with that turret.

### Weapons, decoys and tracers

With **Explosions and shots** on (Team viewer section): missiles, rockets, bombs and torpedoes fly as their own figures with a smoke trail; bullets and shells are tracers; impacts and explosions flash. A shell whose impact the data ties to its shot (the `shot` column) flies from the gun to that impact in the time the impact says, on the arc gravity gives a shell that long in the air. Where the data says what fired (a `gun`, `weapon type` or `ammo type` column), a ship's or tank's **main guns** are drawn bold orange with their arc behind them, **secondary guns** thinner and paler, **anti-aircraft fire** thin and faint, so the main salvos stand out. A tracer drawn **dashed** was worked out from a hit, because the data had no shot. Flares and chaff are drawn as decoys; they are hidden from the unit list unless *Decoys and shells* is ticked.

**Bursts** are as big as what burst, at true scale: a 20 mm round is a spark of less than half a metre, a 75 mm shell a fireball of 1.7 m radius, a 122 mm one 2.7 m, a 380 mm one 8 m; far off they keep a few pixels, fewer the smaller they are. The size comes from the row's own radius or `calibre`, else from the weapon's words; where the data says neither, a burst is drawn with a radius of 2 m. Each is drawn once, also where the recording repeats it. What is no explosion is drawn as none: a mark on a wall, a ricochet, a torpedo at the end of its run, a person's death. A shell in the water throws up water. Bursts are see-through: they never hide a figure or a level behind them.

- **War Thunder**: the replay names a burst only by a number of the game's effects. 3DHeat knows the common ones: rounds of aircraft and flak guns (more than half of all), tank shells, shaped charges, an artillery battery's shells and the four smoke shells that open its fire.
- **World of Warships**: a smoke screen stands puff by puff, each a pale low dome of its true radius, for as long as it stood in the battle; the ships inside stay in sight.
- **Rainbow Six**: gadgets that go off (frag grenades, breaching charges, fire, stun and EMP grenades, smoke and gas) are a short burst in their own colour where they went off. How far each reaches is the [effect radius](#effect-radius); the recording does not say how long a cloud stays, so that is not shown.

**Matches played together.** With many matches of a map loaded there is an explosion somewhere all the time. So as soon as you follow or click a unit, the view shows the explosions, shots, hits, grenade effects and fires of **one** match: that unit's. With nobody picked, up to three matches show theirs; when more play at once, none does. The units of every match stay, weapons in flight with their smoke too. A line at the bottom left says which, and **Show all** brings back the rest. The choice is **Explosions and shots: This match / All / Off** in the Team viewer section, and in the new layout **Explosions** in the row **On the map** over the view. This goes for every game, for overlaid rounds too (a planted bomb always shows).

### Abilities and gadgets

In Dota 2, Deadlock, League of Legends, VALORANT and Rainbow Six the switch **Abilities** (Rainbow Six: **Gadgets**) in the row *On the map* shows what each hero does. The arrow beside it opens the parts:

- **Names**: the ability with its icon over its hero, from the start of the cast to its end;
- **Target line**: to whom, or to where, it was aimed; whom it hurt is marked;
- **Ring**: the ground the ability covers, at its true size for the level the hero had: a circle, a line, a cone or a wall. It lies under the heroes, so they keep their colours, and is drawn round as the cast goes on;
- **Effects**: 3DHeat's own simple effects, in the colour of the ability's icon: a glow at the hero who casts, a beam to whom it hit, a trail behind what flies, a burst where it lands, a slow swirl in a ground that lasts, and fire, smoke or lightning where the ability is that by its name or the game's files. They are signs, not the game's own pictures, and never larger than the known size. The same switch stands as **Effects** beside **Abilities** in the row;
- **Status signs**: who is stunned, silenced, hexed, invisible, in another form and the like;
- **Cast range**: a dotted ring as far as the ability can be cast, apart from the filled ground it covers: *Off*, *Followed hero* or *Everyone*.

The figure plays its hero's own animation for that ability, from the recorded start of the cast; a cast that is broken off stops there, and a channel lasts as long as it was held. Everything is worked out from the moment on the timeline, so seeking, slow motion and playing backwards show the same. The browser, the desktop app and a friend watching your picture draw the same ground and effects.

The numbers are those of the game version the catalogue was made from, which can differ from the match's version after a balance patch. An ability whose size the game's files leave open has no ground drawn, and a direction the recording does not give is not guessed. What each recording holds:

| Game | Cast | Target and direction | Effects in the world | Sizes and ranges |
| --- | --- | --- | --- | --- |
| Dota 2 | start, broken off, end of a channel | yes | projectiles and placed effects the recording names | area and cast range |
| Deadlock | start and end | direction; who was hit | from the recording where it names them | area and cast range |
| Rainbow Six | gadget used, by whom and when | no | the gadget where it lies | where the game's files say |
| VALORANT | which ability, by whom, when and where | no | no | no |
| League of Legends | none in the match data | no | no | cast range in the list of abilities |

Recordings converted with an older extractor have only part of this; a part a recording cannot fill is grey. Convert it again to fill it.

### Effect radius

The burst says that something went off; the switch **Effect radius** in the row *On the map* says how far it reached. In the replay every grenade, charge, gas can, shell, bomb or missile whose size is known gets, at the moment and the place it goes off:

- a **ring** on the ground as far as it does anything, an **inner ring** as far as it does all of it, and a light dome over them. What is over at once fades within two seconds; gas, smoke and fire keep their ring as long as they last;
- its **name**, how many of them it stands for (a burst of pepperballs is one ring, "×3"), who used it, and the reach: *Flashbang · SWAT 1 · 10 m*;
- the **way it flew**, where the recording has it (the place it was thrown from alone gives no line: how it flew is not known then): solid behind it, dashed for what is still to come;
- a ring and a word under **everybody it caught**: *Blinded*, *Stunned*, *Gassed*, *Hurt*. Only whom the recording says so of: somebody who just stood inside is not marked.

The arrow beside the switch opens the kinds, each with how many of it the match has: explosions, flash and stun, gas and pepper, smoke, fire, jammers. With many matches at once it follows the same rule as explosions: those of the picked unit's match.

**Rings are for open ground.** Walls hold much of a blast back; the ring does not know the walls. A **dashed ring** is worked out from the calibre or the filling ("about 6 m"): the blast alone, 2.4 m and 4.4 m times the third root of the explosive's weight in kilograms, where people are thrown down and knocked over. A missile's is worked out from its warhead's published weight, two fifths of it taken as explosive. Fragments fly further. Where nobody knows the size there is no ring, only the name of whom it caught.

| Game | What | Where the size is from | Shown |
| --- | --- | --- | --- |
| Ready or Not | flashbang, nine-bang, stinger, CS gas, launcher rounds, fragmentation grenade | your install, by the extractor's `effects` command | ring, inner ring, duration of gas, who was caught |
| Ready or Not | pepperball, smoke grenade | not in the game's files | burst and who was caught, no ring |
| Ready or Not | C2, explosive vests | your install | not yet: the recording does not say where one goes off |
| Rainbow Six | grenades, breaching charges, claymores, nitro cells, EMPs, smoke | your install's catalogue | ring where it went off; no smoke or gas lasts on, as the recording does not say when it ends |
| Rainbow Six | hard breach charge, gas canister, fire canister | not in the catalogue yet | burst and name, no ring |
| Counter-Strike 2 | HE grenade 8.9 m, molotov 3.8 m, smoke 3.7 m | published for the game | ring; smoke and fire until their recorded end; who was hurt |
| Counter-Strike 2 | flashbang, C4 | not published | who was blinded, no ring |
| Arma 3 | grenades, shells, rockets, bombs | your install: full to the ammunition's range, gone at four times it | ring where the flying round ended |
| Arma Reforger | M67 15 m, shells by their calibre | the real grenade; worked out | ring |
| War Thunder | artillery, shaped charges, flak, HE hits | worked out from the calibre | dashed ring |
| War Thunder | bombs, rockets, tank shells that burst | the recording names neither the bomb nor the filling | no ring |
| World of Warships | HE shells, bombs, rockets | worked out from the calibre | dashed ring |
| World of Warships | smoke screens | the recording | ring for as long as they stood |
| World of Warships | depth charges, torpedoes | not known | no ring |
| DCS World and other Tacview files | bombs and rockets by name (Mk 82, GBU-12, FAB-500 ...) | worked out from their real filling | dashed ring where the track ends |
| DCS World and other Tacview files | missiles by name (AIM-120, R-73, S-300 ...) that hit | worked out from the warhead | dashed ring where it hit, its way, whom it hit and killed; a miss shows nothing |
| World of Tanks | shells | the recording names no shell on an impact | no ring |
| Squad | rockets of helicopters and vehicles | worked out from the warhead; smoke ones not known | dashed ring where they struck |
| Battlefield, VALORANT | | the recordings hold no explosions or ability uses with a place | nothing |
| Dota 2, Deadlock, League of Legends | abilities | | the switch **Abilities** |

A converter can write the reach on the row itself, in metres, in a column `blastRadius`; it goes before everything else. A game's own numbers go into its `catalog.json` (see [Extractors](extractors.md)): an item gets `"effect": { "kind": "gas", "what": ["gas"], "radius": 7, "inner": 2, "seconds": 20 }` in metres and seconds, with `times` and `every` for one that goes off again and again and `walls` for the share left behind a wall. `kind` is one of `he`, `flash`, `stinger`, `gas`, `pepper`, `smoke`, `fire`, `breach`, `emp`, `shell`, `bomb`, `rocket`, `depth`.

### Aircraft, torpedoes and what is dropped

A table can log what a unit sends out on the unit's own rows: World of Warships writes each squadron (`plane:<id>`) and each torpedo (`torpedo:<owner>:<n>`) on its ship's rows, told apart by the `unit` column with `unitKind` (aircraft, torpedo) and `unitType` (fighter, dive bomber, torpedo bomber, skip bomber, scout). Each such unit becomes a track of its own when the file is loaded (the browser and the app the same way), named after its owner, what it is and which of the owner's it is, for example *Smith · dive bomber 2*. The ship keeps only its own positions: it never moves with its planes. In the unit list a squadron is a unit of its own, a torpedo a weapon's flight. A unit's samples are positions, not events: they get no event marks. A `unit` column without `unitKind` (a strategy game's unit type) splits nothing.

- **Squadrons** fly as their planes, as many as are left, each a figure of its navy and role at true size (a US torpedo bomber an Avenger, a Japanese one a Kate, a German fighter a Bf 109 T, scouts a float plane), with the number of planes on their label (*6 planes*, fewer as planes are shot down). The data has the leader's track and the count; the others fly in formation behind it, their places drawn, not recorded. The airship of Airship Escort is an airship. A sample the game only had on its minimap (no height) is drawn at the squadron's height around it, not at sea level.
- **Torpedoes** run from launch to where they end as a torpedo of their diameter (533 mm: 7.3 m, 610 mm: 9 m, 450 mm: 5.3 m, the aerial Mk 13: 4.1 m) and are gone at their end; their launch is no longer drawn as a streak as well.
- **Bombs, rockets, aerial torpedoes and depth charges** (`drop` rows) fall or fly from the owner's squadron nearest the place they come down, in the time the data gives, then burst there: a fireball for bombs and rockets, a column of water for depth charges, a splash where an aerial torpedo enters the water (its run is the torpedo's own). A ship's depth charge sinks from where it was rolled off. Where no squadron is in sight, the drop comes straight down from the squadrons' usual height. Nothing hangs in the air after its burst.

**Aircraft and weapons** in the figures' settings lists each kind the data has (fighters, dive bombers, torpedo bombers, skip bombers, scouts, other aircraft, torpedoes, bombs, rockets, depth charges) with how many are out now; untick one to hide that kind, on the figures, in large datasets drawn on the GPU and in the app alike. Out of sight, a squadron or torpedo follows the same **Out of sight** rule as every unit.

## Cameras

Click a unit or its label to **follow** it; the **Replay** section offers **Chase**, **Orbit**, **Cockpit** (with a head-up display, `H`), **Fixed**, **Padlock**, **Target** and **Satellite**. `V` cycles them, **Camera distance** sets how far. Esc stops.

While the camera follows a unit from outside it, the level between the camera and the unit is not drawn: a wall, a ceiling, a door frame, a wood or a house never hides who you follow. The opening is a circle about the unit on the screen, as wide as the unit is, with a thin dark rim where it goes through a surface. The ground and floor the unit stands on, a hillside beside it and the wall behind it stay; a hill between the camera and the unit is opened. This holds in every game, from the side and from above, in the parallel views and in the race tab's chase camera too; not in the cockpit and padlock views. **In front of the unit you follow: Leave** (beside *Buildings* and *Roofs*) turns it off. In the chase and orbit views the camera also comes in to just in front of a wall, floor or ceiling between it and the unit, and glides back out once the line is clear; plants and water do not count. This needs the level's surface, which is ready a moment after the level loads; until then, and on a map image, the opening alone keeps the unit in sight. The camera turns about a person's upper chest, so pulled in close it stays behind the shoulder; it comes no nearer than 1.4 m (times the size the figure is drawn), so a wall right behind someone in a doorway never leaves only their back in the picture: the opening shows through that wall instead. People (and vehicles) standing between the camera and the unit are cut away the same way, for the view only: they still count, keep their labels and can be picked; the unit you follow is never cut.

- **Unit card**: what it shows fits the unit. An aircraft gets its flight values (airspeeds, Mach, G, energy); a ship or a ground vehicle gets its speed (a ship's in knots), heading, course, turn rate and radius, health, turret and gun, the hits it took and dealt, and - where the recording follows the unit's parts - *Cannot drive*, *Cannot shoot*, what is out now and what has just been repaired. A person on foot gets speed, heading and health, never airspeed, attitude or a turret. Ships are told by their class or, in World of Warships, by their ship index; people by the columns only shooters and MOBAs have. Where the data says nothing, how fast the unit goes decides. Speeds come from the unit's own places: where its shells landed is left out, a respawn or a teleport is no move, and in World of Warships they are the knots the game shows (it speeds up a battle's sailing about five times). The graph under the card and the numbers in the cockpit view follow the same rule.
- **Who sits in the vehicle**: a vehicle's card lists everybody in it at that moment, with their seat (driver or pilot, gunner, commander, passenger) where the recording names it, and *dead* for who died in it. A person's card says what they sit in, as what, and with whom. Click a name to go to that one. Arma 3 recordings say who is in a vehicle but not who drives, and the card says so; Squad names the seats; Arma Reforger tables from converter 0.13 name them too (not yet tried with a real recording). A Battlefield video holds only your own place, so it says nothing about seats. Who rides moves at the vehicle's speed.
- **Seats in the picture**: on a quad, in a boat, on an open bed or in a jeep without a roof you see people sitting. In a closed vehicle (a car, a van, a tank, most helicopters) nobody is drawn, or they would stick out of it: their names stand at the vehicle instead, three of them and how many more. Where the file does not say who sits where (Arma 3), the first two are taken to be in the cab and the others take the free places from the front to the back; the card then says **sitting (assumed, not recorded)**. Somebody looks out of a hatch only when the recording says so (Arma Reforger tables from converter 0.13). Matches of thousands of units show the same. Three cases do not yet: many matches laid over each other in the lean form (only places are read) and a load so large that the app keeps a share of its rows in the view show people on foot where their own rows are; and with Squad matches of that size nobody but the driver is drawn, as only the driver's rows say where the vehicle is.
- **Two-unit view**: pick a **Target** (or Ctrl/Alt-click a unit) to look at it from the followed one; **Swap** exchanges them.
- **Measure**: Shift-click two units for the bearing, range and height difference between them.
- **2D map** (`M`): corner or full view, with trails and names.
- **Bookmarks** (`Shift+M`; `B` until 2026-12-20, which draws now - see [Marking tools](marking-tools.md)): save the moment and the camera; the recording's own kills, deaths and marks are listed too.
- **Events**: every event in time order; a click jumps there. `Page Up` / `Page Down` jump between events; **Pause on event** stops at each.

## Tactical display

![The air demo with the tactical display look (T): wire-frame terrain, kill and event panels](assets/img/en/replay-air-tactical.webp)

The **Tactical display** section draws, for no unit, the selected ones, all, or one kind (aircraft, ground, ships, weapons): velocity vectors and the path ahead, nose and lift lines, radar cones, locks, data links, engagement zones and lines, lines of sight, where players look (view cones), turret aim, the recorded camera, and [aim and shells](aim-and-shells.md) (each volley's aim point, spread, target and where the shells fell; for the selected unit by default).

No line crosses a figure: the people and vehicles are drawn over every line (trails, view cones, look lines, hole outlines), also over one that runs in front of them, so no edge goes through a face. Where players look, turret aim and the recorded camera fade out near the camera: at full strength from 6 m away, gone within 2 m, so a person facing the camera close by does not send their cone across the picture.

War Thunder's server replays give the radar cones, locks and sight lines from their own sensor columns: a radar (or IRST) the recording has on, drawn as the catalogue has it (the installation's own catalogue where you built one), the line to the point the sensors track (`lockX/Y/Z`), and dashed lines to where the sight, pod or drone camera looks (`sightX/Y/Z`) and to the point an optical sensor tracks (`opticX/Y/Z`). Where an aid has nothing to draw, its row is greyed and cannot be set, and in the new layout it stands at the end of its part; its tooltip says which column the recording lacks; for a War Thunder file converted before its converter wrote that column, it says so, and converting the replay again adds it. The keys of the replay (bookmark, map, next view, events) are in the tooltip of the small **Keyboard shortcuts** button at the end of the section, which opens the full list.

A tank's turret turns as the recording has it, whatever the look and aim aids show. World of Warships writes its turrets in radians per gun (`gunId`, `weapon`, `turretYaw`, `turretPitch`); a ship is matched to its model's turrets by the weapon and gun index the model pack names, or, in an older pack, main gun g to turret g + 1. Where very many units are placed by the GPU (thousands of tracks, or a figure overlay of many matches), all this is the same: every turret by its own rows, muzzle flashes, squadrons, drops and shells. Only a load so large that the app keeps a share of its rows in the view, and an overlay read in its lean form, leave them out, rather than show some of the shots as if they were all. Where a turret column has nothing to do with where its player aims (as far apart as random angles: War Thunder's server replays of game version 101421 on, converted before heat3d-wt-replay 0.2.1, read every turret a bit off), the turrets are taken from where the players look instead.

### Engagement lines

**Engagement lines** join two opponents while they fight. Pick who they are drawn for (none, the selected units, all, or one kind), then what draws a line:

| Setting | Default | Meaning |
|---|---|---|
| *Exchanges of fire* / *Within range* | *Exchanges of fire* | *Exchanges of fire*: a line per exchange between two tracks, read from the events. *Within range*: Tacview's multiple engagements, every opponent within **Engagement range** of a unit (1-200 km), the nearest 60 pairs, dashed. |
| **Show before** | 5 s | 0-60 s. How long before the first contact of an exchange its line appears (dashed). |
| **Show after** | 8 s | 0-120 s. How long after the last contact it stays (dashed), unless one side breaks off first. |

An exchange is the contact events (fire, launch, hit, damage, kill, death) of two tracks of opposing teams where one names the other (the other-party column; a weapon's rows count for whoever launched it), with no quiet gap over 10 s. The line is solid from the first contact to the last and shows the range between them. It is never drawn across a death or a respawn: each life is its own track, and a line ends with the first of the two lives. Past the last contact it ends early when one side disengages, and for its last seconds says why:

| End | When |
|---|---|
| *name down* | A death was recorded within 2 s of that life's end. |
| *name out of ammunition* | The data has an `ammo`/`rounds` column and it reaches 0. |
| *name low on fuel* | The data has a `fuel` column and it falls under 5% of what the track had when the exchange began. |
| *name breaks off* | The distance between them grows for 3 s on end, by at least a sixth, with no contact in between; *name* is whoever moved away. |
| *name outnumbered, withdrawing* | As above, and the side moving away faced more opponents in that fight than it had friends in it. |

The exchanges are worked out once per dataset, a few milliseconds at a time between frames ([`engagements.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/replay/engagements.ts)); disengagement is looked for up to 120 s past the last contact.

### Display style

`T` (or the **Show as tactical display** toggle) switches the look to a radar-screen style: glow, outlines, contour lines, a measurement grid, scan lines, range rings, altitude ladders, panels with kills and events, and a **Director** that moves the camera to events by itself.

The kill and event panels list the watched unit's events (the Director's shot, or the unit you follow); with no unit watched, those of the units in view. **Events of all units** lists everyone's. When you jump the camera yourself (an event, a kill, a caster moment), the Director stops so it does not fly the camera back; **Resume director** at the top hands the camera back to it.

![The same air fight in the normal look](assets/img/en/replay-air.webp)

## Engagement ranges

![A rifleman's ranges on synthetic data: the best range dashed, the most range solid, cut behind a house; the ground he sees shaded](assets/img/en/replay-ranges.webp)

The **Engagement ranges** section draws, around the units in question (the selected, followed, target and measured ones), their side, or all of them (nearest the camera first, up to **Most units**), how far their weapons reach:

- one shell per weapon and band: the **least range** dotted and grey, the **best range** dashed, the **most range** solid. Shells are see-through and added onto the picture, so the inner ones show through the outer ones, from outside and from inside;
- shapes follow the weapon: a dome cut at its elevation limits and lowest and highest target height for guns and surface-to-air missiles, a cone along the nose for aircraft guns, rockets and air-to-air missiles, a cone down and ahead for bombs (as far as the fall from the current height carries them);
- **Cut by line of sight**: each shell ends where terrain or buildings block the unit's view, with a bright edge there. Indirect fire (artillery, torpedoes) is not cut. **Shade the ground it sees** tints the ground the unit sees within reach;
- colours: each unit's weapons in shades of its side's colour (a red side red, orange, pink...; a blue side blue, cyan, violet...), also lighter or darker, so they stay apart for colour-blind eyes;
- **Weapons** turns kinds of weapon on and off (small arms, machine guns, cannon, main guns, anti-tank, SAM and MANPADS, air-to-air, bombs and rockets, torpedoes, artillery); **Bands**, **Look** (glass, lines, both) and **Opacity** set how they are drawn.

What a unit carries comes from the data where it says (weapon, ammunition and loadout columns on the rows where the unit fires, launches or equips; the weapons an ACMI recording says it launched), and otherwise from its vehicle's usual armament. The figures come from the game the data is from where it is known (War Thunder, DCS, Counter-Strike 2, Rainbow Six Siege, Valorant, Battlefield 4, 1 and 6, Squad, Arma 3, World of Tanks, World of Warships, IL-2), else from general figures. Each figure is marked: the game's own, a rounded published figure, or an estimate (`*`); hover a weapon in the list for its source.

The line of sight is worked out on the graphics card from the level itself, a few views a frame, only again when a unit has moved; nothing is read back, so the frame rate holds.

Ranges are drawn at the game's own distances: World of Warships plays its ranges and shows its kilometres at twice its ships' model scale (a replay unit is 15 m of a ship's hull but 30 m of a range: a torpedo of 8.0 km runs out after 267 units, the farthest shells land at the firing range / 30), so its ranges use 30 m a unit while the ships keep their true size. Counter-Strike 2 and Deadlock ranges use the engine's inch.

### Ranges from the replay (World of Warships)

A World of Warships replay converted with heat3d-wows 0.11.0 or later carries each ship's real ranges, worked out from the ship as it was fitted in that battle (hull, guns, fire control, upgrades, commander skills, signals) and the game's own parameter tables. The section then shows these instead of the catalogue figures:

- one ring on the water per range, at its true reach, in a colour per kind that is the same on every ship (the list of kinds is the legend): **Seen by ships from** (surface detectability), **Seen by planes from**, **Seen while burning from**, **Seen firing from smoke at**, **Main guns**, **Main guns with spotter plane**, **Secondary guns**, **Torpedoes** (one ring per torpedo the launchers carry), **Anti-air** short, medium and long (from where the aura starts to where it ends), **Radar**, **Hydro** for ships and for torpedoes, **Submarine locator**, **Hydrophone**, **Fighter patrol** and **Smoke cloud**. Each kind turns on and off on its own; only the kinds some ship of the replay has are listed;
- a consumable's range (radar, hydro, submarine locator, hydrophone, spotter plane, fighters, smoke) shows only while it is in use: from the moment the replay says it was used, for as long as it works;
- **Show for**: the own ship, its allies, its enemies (by the recording player's side) and the picked units (followed or selected), picked first, then the nearest, up to **Most units**; when more ships qualify, the panel says how many are shown of how many;
- a solid ring is read from the game's tables; a dashed ring rests on a rule the game does not write down (burning detectability: the fire's kilometres added unchanged; the small-gun skill only up to 139 mm; a ship never seen up close: top modules, no upgrades or skills). Hover a range in the list for its source, the modifiers multiplied in and, where there is one, the assumption;
- **Air ranges as domes** draws anti-air, being seen by planes and fighter patrols as half spheres over the water instead of rings on it.

The rings are not cut by the line of sight (the game's ranges are not) and cost a few dozen numbers per ship a frame; the replay's ranges are read once, a slice a frame.

### View cone

**View cone** draws what a unit sees: a frustum from its eyes along where it looks (the player's view or sight where the data has it, else its heading), as wide as its game's field of view, cut by the line of sight like the ranges, as far as **View reach** (left at its start: the game's visual range where known, else a usual one for people, vehicles, ships and aircraft). Where the data says the player aims or looks through a sight (a `fov` column, a `zoom` or magnification column, a sight name the game's optics are matched against, or an `ads`/`aiming`/`scoped` flag), the cone narrows to that sight's view, easing over a fifth of a second as the game's own zoom does. The list shows each unit's view across in degrees. With **Weapon ranges** off, the ground shaded is what lies in the cone.

### Sensors

**Sensors** draws what a unit's radars, infrared search and track, laser rangefinders and designators, targeting pods, sonar and warning receivers cover: the sector they search about its nose (all round as a dome cut at its elevation limits, else a frustum as wide and high as the sector) out to their reach, cut by the line of sight (warning receivers and sonar are not). For a radar the solid shell is the reach for the reference target, the dashed one for a target with a tenth of its radar cross-section and the dotted one for a hundredth (the reach goes with the fourth root of the cross-section). The figures are the game's specifications from its catalogue, marked as such; where a Tacview ACMI recording has the radar's own state (`RadarMode`, `RadarRange`, `RadarAzimuth`, `RadarElevation`, the beamwidths), the radar is drawn as recorded while it is on, and the list says so. War Thunder's server replays (converted since heat3d-wt-replay's build of 2026-11-17) record which of an aircraft's sensors are on (`sensors`): a sensor the recording has off is left out, one it has on is marked recorded. A drone's or camera's sector turns with where its player looks (`viewYaw`, `viewPitch`: a targeting camera's own direction), not with the drone's nose.

## Objectives

When a match comes with its objectives, the **Objectives** section draws them on the level: capture zones (with owner and capture progress), spawns, airfields, areas and bombing targets, each layer switchable, with labels. An objective with a room of its own (a CS2 bomb site or buy zone, given as its floor and its height) is laid on the first surface below the room's top, its floor, never on the roof over it. They show within seconds of loading, even on a big indoor level: only the level's surface under them has to be read first, not the whole level. They are seen through the ground, and the units are always drawn over them: a unit standing in a zone stays whole, never sunk into its disc or under its bands. With several game modes loaded, **Mode** filters the matches by mode. While matches of more than one mode are shown together, their objectives are hidden: zones of different modes lie on the same ground and would only confuse. Pick one mode (or one match), or tick **Objectives of every mode together** to draw them all. Objectives come from a converter's match file beside the recording or inside a [`.3dheat`](container.md) container. World of Warships battles bring their capture zones too, with the owner over time in the colours of your own side and the enemy's.

Rainbow Six Siege matches bring their bomb sites: each site's two rooms are drawn on their floor as outlines with their names, worked out from where the players stood while the game named the room; a site of the map not played in the match comes from the converter's table of sites as a circle. In the replay only the site of the round at the playhead is drawn, in amber: a thin edge on its floor, under the furniture. Between rounds, and with several matches shown, all sites are there in grey. From inside a room a site is not seen through walls. They are part of the capture-zone layer.

## Labels and statistics

- **Labels**: rules per kind (**Selected**, **Aircraft**, **Ground**, **Ships**, **Weapons**, **AI**): shown or not, which values, and a **Priority** for who gets the space when labels overlap. **Keep labels apart** moves a label beside its unit when it would cover another, and leaves it out where there is no room. **Label size** is 60 to 250 %, and sizes every label over the view: units, events, lock and engagement readouts, objectives, the map grid, place names, and the race and tactics board labels. **Back to name, vehicle, altitude and speed** resets the rules. With many units on screen (hundreds to thousands) a label's values are refreshed in turns, at most about a third of a second old at 3,000 units; the followed, selected and paired units' labels every frame. Turned on over thousands of units, the labels come in over a few frames (at most 150 new ones a frame). Units placed by the graphics card (recordings of 3,000 units or more, overlays of 1,000 figures or more) have labels too: the processor works out where each one is, as the card does, every frame for the units whose labels show and in turn for the rest.
  - Ground units start with name, vehicle and speed.
  - Aircraft start with name, vehicle, altitude and speed.
  - Ships start with name, vehicle, speed and heading.
  - Hover a unit to see every value it has.
- **Statistics**: per team and unit: kills, deaths, shots, hits, hit ratio, take-offs, landings, time airborne, top speed, height and G, distance. CSV export.
- **Charts**: a unit's values over time, two units compared, or one value against another.

## Many matches at once

To lay hundreds or thousands of matches over each other, see [Many matches at once](many-matches.md). Figure details (smoke, fire, other timed effects): [Figures in the figure overlay](figure-replay.md). Tacview feature list: [Tacview parity](tacview-parity.md), a child page of this one.
