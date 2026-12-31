---
title: Tactics board
nav_order: 12
has_children: true
---

# Tactics board

The **Tactics** tab is a drawing board for a team plan: you put little figures on a map, draw arrows for where they go, and press play to watch it happen. Use it to plan a round or an attack before you play. It shares the canvas, camera and [level](levels.md) with the other tabs and nothing else; a plan is not data and draws no heat.

## Your first plan

1. Open the **Tactics** tab. Pick the **Game** (for example Counter-Strike 2) and, for Valorant, press **Load Valorant maps** and pick a **Map**. Or load a [level](levels.md) first.
2. Pick a **Side** (it sets the colour) and press **Top view**.
3. Choose **Place**, pick a figure in **Figures** (use **Search figures** to find one) and click on the map. Place two or three.
4. Choose **Waypoints** (`3`), click on a figure, click each waypoint along the way it should go, and finish the route with **Enter**, a double click, a right click or **Esc**. A ring with a cross marks where it ends.
5. Press **+** under the view to add step 2. Each figure starts where its arrow ended. Draw more arrows there.
6. Press **▶** (or `K`) to play the plan from the shown step to the end.
7. Name the plan in **Plan name** and press **Save**.

![The Tactics tab in top view: game, sides and tools on the left, three figures with Move arrows, a smoke Throw arc, an Area and the steps along the bottom](assets/img/en/tactics.webp)

## Starting a plan

| Control | What it does |
|---|---|
| **Game** | Picks the sides and the figures the palette offers: Counter-Strike 2 (T, CT; players and utility), Rainbow Six Siege (Attack, Defense; every operator, gadgets), Valorant (Attack, Defense; players and generic abilities), Battlefield, Squad, Arma (infantry, ground vehicles, aircraft, boats), DCS / War Thunder / IL-2 (jets, propeller aircraft, helicopters, air defence, ground, ships, weapons), and Other. A plan that already has figures keeps its sides when the game changes. |
| **Plan name** | The name the plan is saved under. |
| **Map**, **Load Valorant maps** | With Valorant chosen: **Load Valorant maps** gets the list of maps from [valorant-api.com](https://valorant-api.com); **Map** then puts the chosen map's minimap down as the level, framed from the top. The image is fetched when chosen and never shipped. Riot's notice is shown while it is on screen (see below). |
| **Side** | The side or squad the next figure, arrow or area belongs to; it takes its colour. Double-click one to rename it. |
| **New team** | Adds another side (any number), in a colour of its own. |
| **New squad of ...** | Adds a squad (Alpha, Bravo, ...) to the side picked, in a lighter or darker shade of the side's colour, and picks it. A squad is on its side for fog of war, the debrief and mission files. |
| Colour, **Rename**, **Remove** | The picked side's or squad's colour (a side's squads keep shades of it), its name; **Remove** takes a squad away (its units go back to its side), or a side nothing on the board belongs to. |

Without a level the board is the flat ground plane. Load a level under **Level** to plan on a real map: a CS2 map exported with the CS2 tool, a level from the library, or a map picture.

## Tools

Every tool has a key: a digit, and a letter the camera does not fly with. Each button shows its digit; its tooltip shows both.

| Tool | Keys | Click | Notes |
|---|---|---|---|
| **Select** | `1`, `V` | A figure, a waypoint, a route, an area or a note selects it. | Shift+click adds or removes; Shift+drag draws a box round what to add; `Ctrl+A` takes everything in the step. The selection gets a transform gizmo (see below), so several figures move, turn and scale together. `Delete` or `Backspace` removes the selection after asking. `M` moves the selected figure to the next click. |
| **Place** | `2`, `P` | Puts the chosen figure down. | A figure is chosen in the **Figures** palette (with **Search figures**). `,` and `.` turn the next figure 15° before it is placed. **Classes** places a soldier of a class of the game (CS2: rifler, AWPer, SMG...; Battlefield: assault, engineer, support, recon; Squad and Arma: squad leader, medic, machine gunner, anti-tank, marksman...), as the figure that shows it and named after it. **Squads** places a whole squad with one click: a new squad of the picked side, its members by class in a wedge. An aircraft or helicopter is placed at its **Flying height** above the ground. |
| **Waypoints** | `3`, `L` | A figure, then each waypoint. | **Move**, **Attack** (wider head) or **Watch** (a thin line at eye height). A route begun on a figure is that figure's way in this step: played back, the figure walks it, and the next step starts where it ended. Begun off every figure, it is a free arrow. |
| **Throw** | `4`, `H` | The thrower, then where it lands. | A dashed arc from the one to the other, and the chosen utility (smoke, flash, molotov, ...) appears where it lands and stays from this step on. |
| **Area** | `5`, `O` | The middle, then the edge. | A disc in the side's colour. |
| **Note** | `6`, `N` | Where the note goes; asks for its text. | Shown as a pin, and its text over it, in the note's colour and size (see [Notes](#notes)). |
| **Draw** | `B` (again: the next shape) | Drag on the level; for a circle, the middle, then the edge. | **Pen**, **Highlighter** (three times as wide, see-through) or **Circle**, in a **Colour** and a **Width** in metres (1 to start with; 0 draws the thinnest line, 5 cm), in its step or **In every step**. While Draw is in hand the plain left button draws instead of turning the camera; fly with the keys, turn with the right button, or hold `Shift` while dragging. Draw, Erase and Measure have the same keys on every tab ([Marking tools](marking-tools.md)). |
| **Erase** | `X` | A figure, route, area, note or drawing. | Removes it from this step on; on its first step, removes it. |
| **Measure** | `U` | Each point of the way to measure. | A white line through the points, with its length in metres and the time it takes running in the plan's game. Finished like a route; it stays until the next click or `Esc`. |

### Finishing a route

While a route (or a ruler) is being drawn, its last point shows how many waypoints it has and how to finish it, and the sidebar shows **Finish**, **Last point back** and **Drop**. Each of these finishes it:

- **Enter**;
- a **double click**: the first click puts the last waypoint down, the second finishes;
- a **right click** without dragging (a right drag still turns the camera);
- **Esc**: it keeps the route when it has at least one waypoint, and drops it when it has only its start;
- picking another tool, which keeps what was drawn.

**Backspace** takes the last point back. A finished route ends in a ring with a cross in its side's colour.

### Pen and finger

No mouse is needed. On a touch screen or a graphics tablet a pen or one finger does what the plain left button does: a tap is a click (two quick taps finish a route), and with **Draw** in hand a drag draws. Two fingers always move the map: pinch to zoom, move them together to pan, twist to turn. A second finger that comes while a line is being drawn drops that line, so a map moved mid-stroke leaves no stray mark. Where no tool takes the drag, one finger or the pen moves the view as before. The pen comes first: a hand resting on the screen beside it neither draws nor moves the map, and a finger stroke begun before the pen touched down is dropped. `tools/smoke-touch.mjs` checks all of this in a real browser, on the 3D view, the Tactics board and the World map, with touch and pen input sent as a screen would.

### Throws and launches

A throw reaches only as far as its game's physics carry it. With **Throw** in hand, pick what is thrown (**Throws**) - the game's grenades, under-barrel grenades and rocket launchers - and, for a thrown one, the **Strength** and how the **Thrower** moves as it lets go: **Standing**, **Running**, **Jumping** or **Running jump**. The hint says how far that reaches on the flat. While the landing point is chosen, a ring round the thrower shows the reach and the dashed arc is the real flight; a landing past the ring comes in to its edge. The flight is worked out from the launch speed (for a thrown one times the strength, plus the share of the thrower's own running and jumping the game passes on), the game's gravity and the projectile's drag, to where it comes down at the landing point's height; a launcher's round ends where the game ends it. Bounces and rolling are not followed.

| Game | Projectiles | Where the numbers come from |
|---|---|---|
| Counter-Strike 2 | Every grenade (smoke, flash, HE, molotov, decoy): full, half (both buttons) and underhand throws | The game's weapon data: throw velocity 750 units/s and 245 units/s running with a grenade; grenade gravity 0.4 of 800 units/s² (Source); a jump of 302 units/s. The 0.9 share of the throw velocity, the strength scaling and the 1.25 share of the thrower's velocity follow the Source grenade code as it is commonly documented. About 36 m standing, further running and jumping. |
| Valorant | A typical thrown ability | An estimate: each agent's ability flies its own way and the numbers are not published. |
| Battlefield, Squad, Arma | Hand grenade; 40 mm grenade; RPG or rocket launcher | Hand grenades are estimates of about 30-40 m on the flat; 40 mm grenades and the RPG-7 take published real-world launch speeds (76 m/s; 115 m/s at launch, the boost not followed), capped at the range catalogue's reach. |
| Other | Hand grenade, 40 mm grenade | As above. |

The table is `src/tactics/throws.json`, each entry marked as the game's own data, a real-world figure or an estimate, with its source.

### Notes

A note is text placed in the world. With **Note** in hand, set the next note's **Colour**, **Size (px)** and when it **Shows**, then click where it goes and type its text:

- **In its step**: shown while its step is shown, as before.
- **Always**: shown in every step and all through playback - a label that stays, such as a site name or a callout.
- **For a while of playback**: shown from **From (s)** for **For (s)** seconds of the plan's time while it plays or while the time slider is in that window, and in its own step while editing. A new one starts at the moment shown.

A selected note can be changed in **Selected**: its text, colour, size, when it shows, and **From** the moment shown. Notes and drawings are on layers like everything else, can be selected, moved with the gizmo and erased.

### Routes on the ground

A route of a unit that drives, walks or sails lies **on the ground** and goes **around** what is in the way: when it is finished (or a waypoint of it is moved), each stretch between two waypoints is looked for over the level's own surface - no steeper than the unit climbs (about 24° on wheels, 31° on tracks, 42° on foot), no step higher than it gets up, round buildings, rocks and walls, never through a mountain. A road through a tunnel or over a bridge is taken where the level has one. Vehicles that are not amphibious stay off water; ships stay on it; soldiers swim only where there is no way round. Where the level has a navigation mesh, soldiers keep to it. Aircraft and helicopters keep straight lines in the air.

While the way is looked for, the sidebar says **Finding a way around obstacles…** (with **Stop**) and the route shows dashed. A waypoint the unit cannot get to (inside a building, up a cliff) moves to the closest place it can reach, and the sidebar says so. Played back, the unit drives along the way found, turning and tilting with the ground. The way is stored with the route, so everyone in a session and anyone opening the file sees the same.

In **Selected**, a route has **Drive on the ground** (off: a straight line, as drawn) and **Find the way again** (after the level changed, or for a plan made without a level). An **Attack** arrow lies on the ground too; a **Watch** line stays at eye height.

### How arrows look

Under **Waypoints**, **How arrows look** sets every arrow on the board: **Thickness**, **Arrow head** (0: none), **Visibility** and the **Line**, **Solid** or **Dashed**. **Back to normal** resets it. A selected arrow has **How this arrow looks**, its own over the board's; **Same as the other arrows** drops it. A unit's arrow is never wider than suits it: a soldier's at most 0.8 m, a vehicle's 3 m, a ship's 10 m, before the thickness. The look is part of the plan: saved, and shared in a session.

### Group routes and formations

Select several units (Shift+click or Shift+drag), take **Waypoints**, and pick a **Formation**: **Keep shape** (they keep how they stand now), **Column**, **Line**, **Wedge**, **V**, **Echelon left**, **Echelon right**, **Box** or **Spread out**, and the **Space between units** (auto: about three of the widest unit's widths). Then click where the group should go - one point, or a few on the way - and press Enter or double-click. Each unit gets its own route to its place in the shape at every point, the shape turned the way the group moves there; who takes which place is worked out so nobody crosses the group. Each route is then laid on the ground as above. While drawing, each unit's way and its place show faintly. The whole move is one change: one Undo, and in a session it reaches everyone at once. Each new route replaces the unit's route in that step.

**Undo** and **Redo** (`Ctrl+Z`; `Ctrl+Y` or `Ctrl+Shift+Z`) step through every change; removing a selection of many things is one step. A line under the plan shows how many figures, routes and steps it has. **Top view** looks straight down (orthographic), **3D view** returns to perspective, **Frame** fits the plan, or the level when the plan is empty.

**Figure size** scales every figure on the board; 1× is true size, which from far above is a few pixels for a person.

## Moving, turning and scaling

Everything on the board can be moved like in a 3D editor: figures, utility, markers, single waypoints and whole arrows, areas and notes. What is selected gets a gizmo at its middle:

| Mode | Handles |
|---|---|
| **Move** | An arrow per axis (X red, Y green and up, Z blue) moves along it; a square moves across its plane; the centre moves over the level under the pointer. |
| **Rotate** | A ring per axis turns about it. A single figure's rings are its own yaw, pitch and roll; a group turns about the world's axes round its middle. |
| **Scale** | Spreads or gathers the selection from its middle along an axis or every way; an area's radius grows with it. |

Pick the mode with its button in **Selected**, or press `R` while something is selected: each press is the next mode (move, turn, size, move). The board has no other gizmo keys, so `W` `A` `S` `D` always move the view, with something selected too, and in the top view they move the map. `,` and `.` turn the selection (or the next figure to place) 15° left and right. All board keys are listed in the [keyboard reference](keyboard-reference.md#tactics-board). Hold **Ctrl** while dragging to snap a move to the **Grid** (metres) or a turn to the **Angle step**. **Snap to ground** (on by default) puts moved people, vehicles, markers, waypoints and areas on the level's surface; aircraft and helicopters keep their height, and a drag along the Y arrow never snaps. Dragging a handle never moves the camera. **Esc** cancels a drag, and every change is one step of Undo.

Waypoints show as dots on the shown step's arrows: click one to select it, drag it to move it, Delete to take it out. The **Selected** section shows the selection's place in metres, a figure's yaw, pitch and roll in degrees and an area's radius, each to type.

## Timing

A figure's route is timed: each segment takes its length over the level - sampled on the surface every couple of metres, so a hill or a staircase between two points counts - at the speed of its movement **mode** for that figure in that game, plus any **wait** at a waypoint. Infantry crawl, crouch, walk (silent), run or sprint; vehicles and boats crawl, go cautiously, normally or rush; aircraft and helicopters fly slow, at cruise, at combat speed or at maximum. A mode the game has not got (CS2 has no sprint) takes the nearest one it has. How a slope slows depends on the game: in CS2 and Valorant only the horizontal distance counts, as in the games; mil-sims slow infantry uphill (Tobler's hiking function) and vehicles by grade.

The speeds come from per-game tables with their sources (see [Movement speeds](tactics-speeds.md)): CS2 by the weapon held, from the game's weapon definitions; Valorant by weapon; Battlefield, Squad, Arma and the air games by vehicle type and class. **Moves as** picks a figure's profile (a weapon, a vehicle type); **Own (m/s)** overrides any mode for that figure. Modes are named as the board shows them: *Crawl*, *Crouch*, *Walk (silent)*, *Run*, *Sprint*; *Cautious*, *Normal*, *Rush*; *Slow*, *Cruise*, *Combat*, *Maximum*.

**Fastest way** (in *Plan*) answers how long it takes to get to a spot you click, from a side's spawn or another spot: the fastest and median times players took in the replays (with how many, pro or public), and the least the map allows, with the whole map coloured by time and the way drawn. It reads the level's movement map, made by the map tool on your computer: see [Fastest way](movement-maps.md).

Each waypoint shows the time from the last one and the time since the plan's start ("+3.9 s · 0:12"). The selected figure's route lists every segment with its mode, length and time, the wait and the arrival. **Arrivals** under **Timing** puts every routed figure on one time line, first arrival on top. With **Play in real time** (on by default) a step lasts until its slowest route arrives and each figure moves at its own speed; **Seconds** is then the step's least length. **Level units per metre** says what the level is in: 39.37 for CS2 maps (game units), 1 for metre maps.

### Top speed and wanted arrival times

No figure ever moves faster than its **top speed**: the fastest of its class's modes for it in the game's table - its **Own (m/s)** speeds where set, else its **Moves as** profile's, else the class's (the **Other** game's class values where a game has none). The **Selected** section shows it under the speeds.

- **Be there (s)** on a waypoint of the route table is when the figure is to be at it, in seconds from the step's start. The way from the last waypoint with a time (or the route's start) to it is spread to arrive then - slower than its modes, or faster up to the top speed. A time that would need more is not met: the figure arrives as early as its top speed allows, the row turns orange and says when that is.
- A figure moved to a new place in the next step without a route slides there no faster than its top speed: where that takes longer than the step's **Seconds**, the step lasts as long as it needs.
- With **Play in real time** off, a route is spread over its step's set seconds, but the step lasts at least as long as the route takes at top speed.

**Speed limits** under **Timing** lists every place the top speeds held the plan back - a wanted time not met, a step made longer - with the step, the figure and the seconds needed and given; a click on one shows its step and selects the figure.

## Keyframes

Below the view, beside **▶**, the **time slider** shows any moment of the plan: drag it to see every figure where it is then (the clock beside it says the moment and the plan's length), and **▶** plays on from there. Choosing a step, or starting to draw, goes back to the step's start.

With a figure selected, **Keyframes at ...** in the **Selected** section sets what it does at the moment shown:

| Channel | What it is |
|---|---|
| **Turret** | The turret's turn from the hull's forward, right positive (figures with a turret). |
| **Gun elevation** | The gun's elevation, up positive (figures with a gun that elevates). |
| **Looks (yaw)**, **Looks (pitch)** | Which way the figure looks, from its forward: drawn as a yellow fan from eye height. |
| **Sensor (yaw)**, **Sensor (pitch)** | Where its sensor (radar, camera, sight) points: drawn as a cyan fan. |

Type a value in degrees to key it at the moment shown; **×** takes the key there out. **Aim turret at…**, **Look at…** and **Point sensor at…** aim at the next click on the level (`Esc` stops), from the moment shown, in one of two ways:

- **Keep looking at the point**: the turret (or the eyes, or the sensor) stays on the point while the unit drives and turns. **Stop here** lets go at the moment shown: from then on it keeps the angle to the body it has there.
- **Keep the angle to the body**: both angles are keyed, and the turret turns with the hull.

A change of aim is never a jump: a turret turns at about 40° a second, the eyes faster. The aim changes are listed with their times (a click jumps there; **×** takes one out). The times the figure has keys at are listed as buttons that jump there. Between two keys a value turns the short way round; before the first key and after the last it holds. Played back, turrets turn and guns rise on the figures themselves, and the fans follow.

## Playback: turns, shots and aircraft

- Units turn round the corners of their routes, never in one jump: a soldier on the spot, a tank over about its length, an aircraft in a wide curve. Setting off, a unit turns from where it faced; moved to a new place in the next step without a route, it turns to go there and then to how it is set there.
- An **Attack** arrow from a unit makes it fire at where the arrow ends all through its step: muzzle flashes, tracers and impacts (and smoke where a big gun hits). Rifles fire bursts, cannon longer bursts, a tank's main gun a round every few seconds. A standing soldier turns to face the target; a turret turns onto it unless it is told to look elsewhere.
- Thrown utility flies its arc and appears where it lands when it lands.
- Aircraft and helicopters fly their routes in the air: the waypoints go at the **Flying height** above the ground (set it in the palette while placing or drawing the route), each with a line down to the ground; **Height above the ground** in **Selected** changes a waypoint's. Played back, they climb and dive with the route and bank into turns.

Everything that plays follows from the plan and the moment alone, so everyone in a shared session sees the same turns, shots and aims on the one shared clock.

## Tasks

What a unit does while it moves or stands - attack, defend, patrol a route for a while, sweep an area, overwatch a sector, hold until a go-code, fly a CAP - is a task: select units and press `I`. Tasks run alongside routes, keyframes and each other, show as symbols on the units and the map, and play back. See [Unit tasks](tactics-tasks.md).

## Compare with match data

**Load match files…** reads CS2 match tables of the map (the CS2 tool's Parquet files, as many as wanted; only the columns needed, in the background); **Use loaded data** takes the data loaded in the viewer. Then:

- **Earliest arrival on the map** colours the map by the time since round start that a player first reached each spot - the button **Fastest** shows the quickest over all rounds, **Typical (median)** the middle round - green early to red late, for one side or both. It shows what is possible when.
- The selected route is compared with what players achieved from its start (or from the round's start) to its end, each end a disc of the set radius: "Fastest observed 14.2 s, p10 15.0 s, median 18.3 s over 41 runs; your plan 15.1 s".
- The speeds players really moved at - running, walking, crouching, from the tables' walking and duck columns - in m/s.

## Steps

The bar below the view holds playback, the time slider (see [Keyframes](#keyframes)) and the steps. A plan starts with one; **+** adds one, and each figure starts it where its route in the last step ended; **−** removes the one shown. **Seconds** is how long the shown step takes when played. **▶** (K) plays from the shown step to the end: figures with a route walk it, figures moved to a new place in the next step slide there, the rest stand. While a step is shown, each figure's place in the next step is drawn as a faint ghost, and the last step's arrows faintly under this one's.

## Layers

The **Layers** section lists the board's layers, the top one first. Everything on the board - figures, routes and arrows, throws, areas, notes and drawings - is on a layer; a board starts with one, **Base**.

| Control | What it does |
|---|---|
| The round button, or a click on the name | Makes the layer the active one: whatever is placed or drawn next goes on it. Activating a hidden layer shows it. |
| Double click on the name, **Rename** | Renames the layer. |
| **Shown** | Off, nothing on the layer is drawn, played or picked: a plan left out of the view. A hidden unit's routes, throws, attacks and tasks are hidden with it, on whichever layer they were drawn. |
| **Locked** | On, the layer is drawn and played but nothing on it can be selected, moved, erased or added to. A route can still start on one of its figures; the route goes on the active layer. |
| **New layer** | Adds a layer on top and makes it active. |
| **Copy as alternative** | Copies the active layer - its routes, throws, areas, notes, drawings and the figures on it - as a new layer and hides the original. Routes of figures on other layers stay those figures' routes, so the copy is a second plan for the same figures. |
| **↑** / **↓** | Moves the active layer up or down the stack (the base layer stays at the bottom). |
| **Remove layer** | Removes the active layer and everything on it, after asking; the routes of its figures on other layers go with them. Undo brings it back. |
| **Move the selection to ...**, **Layer** (in **Selected**) | Puts the selected things on the active layer, or on the one picked. A unit takes along its routes, throws and attacks on the layer it was on, and the tasks only it has; its routes on other layers (alternatives) stay. |
| **Draw only the active layer's routes** | Leaves the other layers' routes and arrows out of the view while they still play: see every figure move, and only the routes of the squad being worked on. |

Where two shown layers both give a figure a route in the same step, the route on the upper layer is the one it walks; the panel says how many figures that is in the shown step. To compare alternatives, keep them on separate layers and show one at a time: playback, timing and arrivals follow what is shown.

### Show routes

**Show routes**, under the layers, picks which routes and arrows you see - only the view: units still move, nothing in the plan changes, and everyone in a session picks their own.

| Control | What it shows |
|---|---|
| **Steps**: **This step**, **This and the one before**, **All steps** | Routes of the shown step only; also the step before, faintly (the usual); or of every step, the others faintly. |
| **Only the selected units** | Only the routes of the selected units (and selected arrows). |
| **Teams** | A box per side: off hides that side's routes. |
| **Group moves** | A box per formation move (its shape, how many units, its step): off hides its routes. |

A hidden route cannot be picked on the board.

## Saving

The **File** section holds **Save**, **Open** and **Clear**. **Save** writes the whole board as `<name>.h3dplan.json`: plain JSON with a `version` (2), the sides, steps, layers, figures with a place per step and their keyframes, routes and arrows with their modes, pauses and arrival times, throws, areas, notes and drawings. **Your name** is written into the file with the time it was saved (shown when it is opened again), so boards from several people can be told apart. **Open** reads a board back; boards saved before layers existed (version 1) open with everything on the base layer. A file of a newer version, or one that is not a board, is refused with the reason. **Clear** empties the board; Undo brings it back.

The board is also kept in the browser a moment after each change and comes back when the viewer is opened again; the **File** section says when it was last kept. Where the browser does not allow it (a private window, blocked site data) or has no room for a large board, the board works the same and only the file keeps it.

## Mission files

**Open mission…** in the **File** section reads a game's mission file as the starting board, in place of the board (Undo brings it back). A board with something on it asks first, in the viewer's own dialog. When the levels folder holds the mission's level (the DCS theatre's area with most of its units, the War Thunder level, the Arma world, the IL-2 map), it is loaded with it:

| Game | File | What comes in |
|---|---|---|
| DCS World | `.miz` | Each coalition (Blue, Red, Neutral) on its own layer; every plane, helicopter, vehicle, ship and static of every group as a figure where the mission puts it, facing its heading, named as in the mission (names kept in the mission's dictionary are looked up); each group's route as a route of every unit in it (the wingmen keep their places off the lead), with the leg speed as the unit's own cruise or normal speed and the arrival times the mission holds waypoints to (**Be there**); airfields where routes take off and land, FARPs, trigger zones (as areas) and each side's bullseye on a **Mission places** layer. Positions are DCS's own metres, as the DCS levels lie, so the mission falls on its theatre's level. |
| War Thunder | `.blk` (text) | A user mission as the mission editor saves it: each army on its own layer, every unit block a figure with its waypoints. |
| Arma 3 | `mission.sqm`, mission `.pbo` | The Eden editor's layout (and the older pre-Eden one), text or binarised: each side (BLUFOR, OPFOR, Independent, Civilian) on its own layer; every group's soldiers, vehicles, aircraft and boats where they stand and which way they face, the group's waypoints as its route; markers as notes and objectives, triggers as areas. |
| IL-2 Great Battles | `.Mission` (text) | Each coalition on its own layer; planes, vehicles (the drivable tanks too), ships and trains, a leader and the units following it one group, with the waypoints their links lead through. |
| Arma Reforger | `.layer` (text) | Groups, characters and vehicles placed on their own, their waypoints, and bases, spawn points and capture areas as **Mission places**. |

Every one of them also goes the other way: **Save as mission…** writes the board back into the mission it came from, or into a new one ([Mission planner](mission-planner.md)).

A unit type the figure catalogue knows gets its own figure; others get one judged from the type name (an Arma `..._MBT_...` is a tank), else the generic figure of their kind. Hide the other side's layer to plan with your own side only.

The readers share one shape (sides, groups with units and routes, places), so other games' mission files can follow. The importers live in `src/tactics/missions/`.

Every change to the board is also recorded as a list of operations - add, change or remove one thing by its id, or change the board's own settings - signed with **Your name**. Two people's changes to different things never overwrite each other, which is what a shared session will exchange.

## Figures

Every figure is built by the viewer itself: simple shapes to a type's published size, with the features that tell it from its neighbours - a tank's road wheels and turret, the guns, missiles and radars of an air-defence vehicle, an aircraft's wing plan, tail and engines, a helicopter's rotors and stub wings. Nothing is taken from a game. A design a game invented is shown as the generic figure of its class. The board's figures are drawn by the graphics card as instances, so thousands of them play smoothly; at most 250 figure names are written over the view at once. See [Figures](figures.md#which-figure-a-unit-gets) for how data finds its figure.

## Riot's notice

Valorant maps are shown under Riot Games' "Legal Jibber Jabber" policy, which allows free community projects to use them and asks for this notice wherever they appear: *3DHeat was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.* The abilities on the board are generic shapes, not Riot's art.
