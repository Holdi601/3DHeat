---
title: Mission planner
parent: Tactics board
nav_order: 3
---

# Mission planner

The [tactics board](tactics-board.md) can open a mission of DCS World, War Thunder, Arma 3, IL-2 Great Battles or Arma Reforger, or a Falcon BMS pilot's data cartridge, let you change it on the map, and write it back as a file the game loads: routes moved, waypoints added, tasks given, new flights and ground groups placed, groups taken out. Everything else in the mission stays as the mission editor wrote it.

The buttons are in the board's **File** section: **Open mission…** reads any of them, **Save as mission…** writes the board for the game you pick. DCS comes first below; [War Thunder](#war-thunder-user-missions), [Arma 3](#arma-3-missions), [IL-2](#il-2-great-battles-missions), [Arma Reforger](#arma-reforger-layers) and [Falcon BMS](#falcon-bms) work the same way with what their files hold.

## The mission's level

When a mission is opened, its level is loaded from the levels folder, if it is there: for DCS the area of the mission's theatre that holds most of its units, for the other games the level of the mission's map (a War Thunder level, an Arma 3 or Reforger world, an IL-2 map). A level you had loaded is replaced unless it is that one already; the chip over the view says which level came in, with a way to change it. Without a levels folder (or without that level in it) the line under the button says which level the mission is set on.

Most levels lie in their game's own metres, so a mission falls on its level as it is. An IL-2 level lies on the earth (metres east and north of a point, as IL-2 recordings do); its `.json` says how, the mission is moved onto it when it is opened, and moved back into the game's metres when it is written, to well under a millimetre.

## Opening a DCS mission

**Open mission…** and pick a `.miz`. The board is replaced by the mission (Undo brings the old board back), and a short summary says what came in: how many groups, units and waypoints, which theatre, the start time and date, and the weather.

| In the mission | On the board |
|---|---|
| Coalitions (Blue, Red, Neutral) | One layer each, so one side's planners can hide the other side |
| Groups of planes, helicopters, vehicles, ships and statics | Every unit a figure where the mission puts it, facing its heading, with its name |
| A group's route | A route for every unit of the group (the wingmen keep their places off the lead), with the leg speed as the unit's own speed and the times the mission holds waypoints to as **Be there** times |
| Waypoint tasks | [Unit tasks](tactics-tasks.md): Orbit as an orbit (a racetrack between its waypoint and the next), AttackGroup and EngageGroup as an attack on that group, Bombing as a strike, an engagement in a zone as close air support, SEAD or a sweep (by the targets it may engage), Escort and Follow on their group, FireAtPoint as suppression, Hold as a hold, the ROE and alarm state options as weapons and alarm states, a stop condition as the task's time. Anything else (Land, EPLRS, tanker, a switched waypoint) comes in by its DCS name. |
| The group's main task (CAP, CAS, SEAD …) | A task with that name, from the start |
| Airfields where routes take off and land, FARPs, trigger zones, each side's bullseye | A **Mission places** layer |
| Skill, unit and group ids, start time, date, weather, briefing | Kept with the plan, for writing it back |

DCS positions are the theatre's own metres (x north, y east), which is how the DCS levels lie, so the mission falls on its theatre's level where it belongs.

The plan remembers which figure is which unit of which group, also in a saved `.h3dplan.json`. The `.miz` itself is kept only while the viewer is open; after a reload, **Save as mission** asks for it again.

## Saving a DCS mission

**Save as mission…** with **DCS World** as the game. The dialog asks what to write into:

- **The mission it came from.** The original `.miz` is patched and saved as a new file (`<name> (3DHeat).miz`); the original is never overwritten.
- **Another mission file** (**Pick a .miz file…**): the same, into a mission you choose, for example one of the same theatre with your own triggers. In a mission the plan did not come from, the plan's groups are added and that mission's own groups stay as they are; the dialog says so.
- **A new mission** for a theatre you pick: a minimal mission with CJTF Blue and CJTF Red, the board's groups in it, and the start time, date and weather of the mission the plan came from (default ones otherwise).

Before anything is written it shows how many groups, units and waypoints the mission will hold, which groups change, which are added and taken out, how many stay as they were, and a list of what the mission cannot hold as the board has it. **Save .miz** downloads the file.

### What changes in the file

The mission is edited as text, value by value. A group whose units, route and tasks are as they came in is left byte for byte; when nothing changed at all, the file is the very same file. Every other file of the `.miz` (options, warehouses, briefing pictures, sounds, scripts) is copied as it was stored.

| On the board | In the mission |
|---|---|
| A unit moved or turned | Its x, y, height and heading (and an aircraft's `psi`); the group's place and first waypoint move with the lead |
| A waypoint moved | Its x and y (and an aircraft's height); the leg's speed where the leg changed |
| A **Be there** time set or cleared | The waypoint's ETA, locked or unlocked |
| A waypoint added or taken away | The group's point list written again: the waypoints that stay keep everything they had (type, airfield, parking, formation, properties, tasks); new ones are turning points |
| A task changed, added or taken away at a waypoint | That waypoint's task list: the entries the board left keep their text, the board's new ones are written, the ones the board does not show (switched off, options it has no state for) stay |
| A figure changed to another kind | The unit's type (check its loadout and livery in the Mission Editor) |
| A figure placed that no group holds | A new group in its side's first country (a side without one gets CJTF Blue or Red); figures that share a task form one group, and a figure sharing a task with a mission group joins it |
| All figures of a group deleted | The group taken out |
| A layer hidden | Its groups are left as they are in the file |

An aircraft's waypoint drawn on the ground (where a click on the map puts it) is flown at the height of the waypoint before it; a new flight placed on the ground starts in the air. New flights get a default fuel load, no weapons and a callsign: set them in the Mission Editor.

### Board tasks as DCS tasks

| Board task | DCS task |
|---|---|
| Orbit, patrol, screen (aircraft) | Orbit (a racetrack between its two points, else a circle, at its height and speed) with an engagement of air targets |
| Attack on a figure | AttackGroup on that figure's group |
| Attack on a point | An engagement of ground targets in a zone (aircraft), FireAtPoint (ground units) |
| Close air support, SEAD, sweep | An engagement in the task's area of ground targets, air defences, or aircraft |
| Strike | Bombing of its point |
| Intercept | EngageGroup on the figure's group, else an engagement of air targets |
| Escort, follow | Escort (aircraft) or Follow, on the figure's group |
| Defend, hold, guard, block, overwatch | Hold (ground units), a circling orbit (aircraft) |
| Suppress | FireAtPoint with the task's radius |
| ROE, alarm state | The ROE and alarm state options |
| A task's time limit | A stop condition after that many seconds |

Board zones are trigger zones: a mission's zone of that name moved or resized on the board gets its new middle and radius (a quad zone keeps its shape: its four corners are moved and scaled about its middle; the board shows a quad as the circle round its corners); a map drawing's circle of that name is moved or resized the same way; a new zone becomes a circular trigger zone in its side's colour. A trigger zone the board no longer shows stays in the mission, because its triggers may use it. Checked on 400 of the game's missions (2,732 zones, 314 quads): written back unchanged, then every zone moved, resized and one added, read back where the board put them, saved again unchanged.

A new group's main task follows its tasks (SEAD, CAS, Ground Attack, Fighter Sweep, Intercept, Escort, CAP); a mission's own groups keep theirs. A ground patrol, a ground sweep and the board's other tasks (seize, breach, phase lines …) have no DCS task; they are listed as warnings and the route is written without them.

## War Thunder user missions

**Open mission…** reads a War Thunder user mission as the mission editor saves it: a text `.blk` from the game's `UserMissions` folder. **Save as mission…** with **War Thunder** writes the board back into it (saved as `<name> (3DHeat).blk`), or makes a new single mission on a level you name (the level's file name, such as the one in the mission's `level` line, without `levels/` and `.bin`).

| In the mission | On the board |
|---|---|
| Unit blocks in `units`: aircraft (`armada`), tanks and other vehicles, anti-aircraft guns, infantry, ships, structures | A block stands for a whole flight or platoon: as many figures as its `count`, on its army's layer (army 1 Blue, army 2 Red). The first stands where the block's matrix puts it, facing where it faces, named as the block; the others stand in rows behind it (named `<block> 2`, `<block> 3` ...), roughly as the game lines them up. |
| A unit's `way` waypoints | Its route, with each waypoint's speed |
| `attack_type` (fire at will, return fire, hold fire) | The unit's weapons state |
| Orders in the triggers: `unitAttackTarget`, `unitMoveTo`, `unitSetProperties` | Tasks of the units they name (a squad stands for its members), named after the trigger: an attack on a unit (on an area: an attack there, close air support for aircraft), a follow, a move to an area (a game task), a weapons state. A task sits at the waypoint whose area a `unitWhenInArea` condition waits for, else at the start. |
| Level, time of day, weather, date | Kept with the plan; the summary shows them |
| `areas` | Spheres, boxes and cylinders as areas, points as notes, on the **Mission places** layer |

War Thunder's world is x east, y up, z north, and the War Thunder levels lie in the viewer with z mirrored, so a mission falls on its level where it belongs.

Writing back works as for DCS: a unit block the board left as it was stays byte for byte; a moved or turned unit gets a new matrix, a moved waypoint a new position, a changed weapons state a new `attack_type`, a figure changed to another kind a new `unit_class`, more or fewer figures of a block a new `count` (the game lines them up behind the first, so only the first figure's place is written); waypoints added or taken away rewrite the unit's `way` block (the waypoints that stay keep their text); a figure no block holds becomes a new unit block; a block whose figure was taken off the board is taken out. A mission zone moved or resized on the board gets a new matrix; a new zone becomes a sphere area named as the zone. The mission's own triggers, objectives and other areas stay as they were.

### Board tasks as War Thunder triggers

War Thunder gives units their orders in the mission's triggers, not at their waypoints. The board's tasks are written as triggers of their own, in a trigger folder `p3d_plan`; each fires at the mission's start, or, for a task bound to a later waypoint, when the unit comes within reach of that waypoint (a sphere area `p3d_<trigger>_wp` there, 500 m for aircraft, 150 m for ships, 30 m for ground units).

| Board task | War Thunder order |
|---|---|
| Attack, strike, intercept, CAS, SEAD on a unit | `unitAttackTarget` on that unit's block |
| Attack, strike, CAS, SEAD on a point or area | `unitAttackTarget` on the other sides' units standing in the area (150 m round a point; 500 m for aircraft); with none there, on the area itself (a sphere `p3d_<trigger>_tgt`), which the game's AI may not carry out: the summary says so |
| Follow, escort | `unitMoveTo` with `follow_target` (aircraft 150 m behind and 200 m above, ground units 30 m behind) |
| Weapons state | `attack_type` at the start; a later one `unitSetProperties` |
| Hold (ground units, ships) | `unitSetProperties` `cannotMove`, for its time when it has one, or until its time when it holds from the start (`wait`, then moving again) |

Every other task (patrol, orbit, sweep, defend, recon ...) has no War Thunder order and is listed in the summary. Each trigger keeps the task it was made from in its comment, so opening the mission again shows the task as it was; each save rewrites the `p3d_plan` triggers and the `p3d_` areas from the board, so change them on the board, not in the mission editor. A task read from one of the mission's own triggers stays in that trigger: changed on the board, it is listed in the summary as one to change in the mission editor. A structure takes no orders. A new mission makes the first Blue unit the player's.

The writer was checked against the game's own missions (4863 of them, turned into text on this machine): every one read, written back unchanged byte for byte, written with a moved waypoint, attack, close air support, weapons state, hold and follow tasks, a new tank and a new zone, then opened and saved again unchanged; every parameter the writer puts into a unit, trigger, condition, action or area is one the game's own missions use in the same place, with the same type.

## Arma 3 missions

**Open mission…** reads an Arma 3 mission: a `mission.sqm` as the Eden editor saves it (or in the older pre-Eden layout), or a mission `.pbo` with its `mission.sqm` inside. A binarised `mission.sqm` is read back as text. The world comes from the mission's name (`Name.Altis.pbo`, a `Name.Altis` folder); a `mission.sqm` picked on its own does not name it, so the world is taken from the terrain addons the mission needs, and the summary says so.

| In the mission | On the board |
|---|---|
| Sides (BLUFOR, OPFOR, Independent, Civilian) | One layer each |
| Groups and their soldiers, vehicles, aircraft and boats; empty vehicles | Every unit a figure where it stands, facing its direction; a unit's kind from the game's own catalogue where the levels folder has it (its class and the real vehicle it stands for), else from the words of its class name |
| A group's waypoints | Its route; a waypoint's type as a task (Seek and Destroy a sweep, Destroy an attack, Guard, Hold, Sentry a screen, Support an overwatch, Cycle a patrol back round the route, Loiter an orbit), others (Get In, Unload …) by their names; its combat mode as the weapons state and its behaviour as the alarm state |
| Markers, triggers | Notes and objectives, areas, on **Mission places** |
| Props (walls, boxes, signs) | Left off the board; they stay in the file |
| Date, time of day, overcast | Kept with the plan; the summary shows them |

**Save as mission…** with **Arma 3** writes the board back into the mission it came from, value by value: what the board left as it was stays byte for byte, and a plan with no changes gives the very same file. A moved or turned unit gets a new `position` and `angles` (`azimut` in the older layout); a figure changed to another kind a new class; a moved waypoint a new position; a waypoint's tasks its type, combat mode and behaviour. Waypoints added or taken away, units joining a group or leaving it, groups added or taken out: the list they are in is written again, the items that stay keeping their text under their new number. New entities get ids past the editor's, links to what was taken out go with it, new soldiers and vehicles get stock classes of their side, and new vehicles a stock crew. A binarised `mission.sqm` that changed is written as text, which the game reads the same; a `.pbo` gets its `mission.sqm` replaced and its checksum made again. A new mission is a minimal Eden mission for a world, with the plan's groups, start, date and overcast: put the `mission.sqm` into a mission folder named `<name>.<world>` and save it once in Eden so it lists the addons it needs.

### Board tasks as Arma 3 waypoints

Arma gives a group its tasks at its waypoints: one type per waypoint, with a combat mode and a behaviour.

| Board task | Arma 3 waypoint |
|---|---|
| Attack, strike, intercept, CAS, SEAD on a unit | Destroy, attached to that unit (`AttachedTo`, Eden missions) |
| Attack, strike on a point; sweep, CAS, SEAD, intercept, seize | Destroy; Seek and Destroy |
| Guard, defend, secure; hold, block; screen; overwatch; patrol; orbit | Guard; Hold; Sentry; Support; Cycle; Loiter |
| Weapons state, alarm state | The waypoint's combat mode and behaviour; from the start, the group's own (Eden group attributes) |

A task from the start other than a state (a guard, a sweep, an attack) becomes a first waypoint: at the task's point, at the unit it acts on, or where the group stands. A second typed task on the same waypoint, an escort or a phase line have no waypoint and are listed in the summary; so are states from the start in the older layout, which keeps none for a group, and routes given to an empty vehicle.

Board zones: a mission zone (an area marker or a trigger) moved or resized on the board gets a new position and size (an ellipse or rectangle keeps its shape, scaled); a new zone becomes an ellipse marker named as the zone, in its side's colour.

The writer was checked against the game's own missions (282 `mission.sqm` from its mission PBOs, text and binarised): every one read, written back unchanged byte for byte, written with moved routes, an attack on a unit, start states and a start task, a new tank with its own tasks, a zone moved and resized and a new zone, then opened and saved again unchanged, and made into a new mission; every entry the writer puts into a waypoint, group, marker or trigger is one the game's own missions use in the same kind of class.

## IL-2 Great Battles missions

**Open mission…** reads an IL-2 mission as the mission editor saves it in text (`.Mission`), or in the binary form the game runs and ships its own missions in (`.msnbin`: the single missions, the campaigns, the Tank Crew missions). A binary mission is first turned into the editor's text, which is then read the same way. Planes, vehicles (the drivable tanks too), ships and trains are figures on their coalition's layer (Allies Blue, Axis Red), facing their heading. A leader and the units whose entities follow it are one group. Each group's waypoints, in the order the mission's links lead through them, are its route, with their speeds. Attack-area, attack-target and cover commands come in as close air support, attack and escort at the waypoint that triggers them; other commands come in by name. Airfields, icons, objectives and check zones go on **Mission places**. When the map's level is loaded, the mission is moved onto it from the game's metres, and written back in them. The game's heights count from the map's own zero, which lies below sea level on some maps (50 m on the Moscow map); the level's heights are above sea level, and the difference is added on the way onto the level and taken off on the way back.

**Save as mission…** with **IL-2 Great Battles** patches the mission it came from (`<name> (3DHeat).Mission`) or makes a new one on a map. A mission opened as `.msnbin` is saved as the editor's text `.Mission` of it: open that in the mission editor, which saves the binary form. The board does not write `.msnbin` itself: newer binary files carry a check value whose making is not known. A moved or turned unit gets its new position and heading, with its entity. A moved waypoint gets its position and speed. A waypoint taken away is cut out of the links: what led to it now leads to what it led to. A new waypoint is linked in after the one before it. New units are objects with entities following their leader, and a new group starts at the mission's beginning. Groups taken off the board leave with their own waypoints and commands. Board zones are check zones: one of the mission's moved or resized, a new one added (linked to nothing).

### Board tasks as IL-2 commands

IL-2 gives units their tasks with command blocks: a waypoint (or a timer) leads to a command, the command names the group's lead. The board's tasks are written as commands of their own, as the game's missions build them:

| Board task | IL-2 command |
|---|---|
| Attack, strike, intercept, CAS, SEAD, suppress on a unit | Attack Target on that unit |
| CAS, SEAD, attack, suppress on a point or area | Attack Area on ground units there (a strike: on ground targets such as buildings) |
| Sweep, intercept, orbit, patrol, screen, hold (aircraft); intercept, defend of anti-aircraft guns | Attack Area on air targets |
| Defend, guard, block, overwatch (ground units) | Attack Area round the waypoint |
| Escort, follow (aircraft) | Cover on the other unit |
| Hold (ground units, ships) | A timer between the waypoint and the next: the group waits its time there |
| Take-off, landing (game tasks) | Take Off, Land |
| Weapons state | The waypoints' priority from where it is set on (low: engage at will; medium: when attacked; high: ignore the enemy) |

A task from the start fires a second after the mission begins. A task at a later waypoint fires when the group reaches it; with a waypoint after it, the group goes on after the task's time (10 minutes when the task has none, which the summary says): a timer ends the command (Force Complete) and leads on along the route, as the game's own missions do. Every block the board writes is named `p3d_...` and keeps its task in its description, so opening the mission again shows the task as it was; each save takes them out and writes them again from the board, so change them on the board, not in the mission editor. A task from one of the mission's own commands stays in that command: changed on the board, it is listed in the summary as one to change in the mission editor. Tasks with no IL-2 command (recon, an escort of ground units, a defend of aircraft ...), a hold with no time or no waypoint after it, are listed in the summary.

New units get the paths (script and model) the game's own missions use for that type.

## Arma Reforger layers

**Open mission…** reads a scenario layer as the Workbench saves it in text (`.layer`, or a world `.ent` saved as text); the game's own worlds ship in a binary form and are refused with the reason. Groups (`SCR_AIGroup`) are one figure each, with the waypoints their `m_aStaticWaypoints` name as their route; characters and vehicles placed on their own are a figure each; Scenario Framework slots that spawn a group, character or vehicle come in with the slot waypoints of the layers their waypoint set names. Waypoints keep their type: Search and Destroy as a sweep, Attack, Defend, Wait as a hold, Cycle as a patrol back round the route, Follow, Suppress, Observation Post as overwatch, Scout as recon; others (Get In, Get Out …) by their names. Military bases, player spawn points, capture areas and Scenario Framework areas and tasks go on the **Mission places** layer. The side is the faction the entity or its prefab names (US BLUFOR, USSR OPFOR, FIA Independent). Positions are the world's (x east, z north), as the Reforger levels lie; a child entity's place is worked out through its parents.

**Save as mission…** with **Arma Reforger** patches the layer: an entity the board left as it was stays byte for byte; moved or turned units get new `coords` and heading in their parent's frame; waypoints moved, added or taken out update the waypoint entities and the group's list (a waypoint no other group uses leaves the file); a waypoint given another task gets that task's stock prefab; new figures become stock US, USSR or FIA fire teams or vehicles; entities taken off the board are taken out. A new layer for Everon, Arland or Kolguyev holds the plan's groups and vehicles, to add to a scenario in the Workbench.

Zones: a capture area, Scenario Framework area or trigger of the zone's name moved on the board gets new `coords` (its height kept), resized a new radius where the entity keeps it (`SphereRadius`, or the area's `m_fAreaRadius`); a new zone becomes a character trigger (the stock `TriggerCharacterSlow` prefab, a sphere of the zone's radius), named as the zone. Opening the layer again shows triggers as zones for the scenario maker.

Tasks: a waypoint's task is its prefab (Search and Destroy for a sweep, Attack, Defend for defend, guard, block and secure, Wait for a hold, Cycle for a patrol, Follow for follow and escort, Suppress, Observation Post for overwatch, Scout for recon and screen). An attack, follow or escort on another group names that group in the waypoint (`m_sEntityName` of its entity parameters; the group needs a name in the layer, new groups get one). A group's weapons state from the start is its own combat mode setting (`SCR_AIGroupSettingsComponent`: fire at will, hold fire, return fire), read and written; its other tasks from the start become a first waypoint, at the task's point, at the group it acts on, or where the group stands. Alarm states, weapons states later on the route, states of vehicles and characters on their own, and changes to Scenario Framework routes beyond moving their waypoints are listed as warnings. Zones are not written yet.

The writer was checked on the game's 89 scenario worlds turned into text: every one read, written back unchanged, written with an attack, a weapons state and a task from the start, two new fire teams (one attacking the other, one following a group of the world), saved again unchanged and made into a new layer; every line it writes is one the game's files use in that kind of block, or (the named entity of an entity waypoint) one the game's scripts declare.

## Falcon BMS

**Open mission…** reads a pilot's data cartridge: `User\Config\<callsign>.ini` in the Falcon BMS folder, or the copy a TE keeps beside it (`Data\Campaign\<TE>.ini`). Its steerpoints 1 to 24 are one flight's route (its lead where steerpoint 1 is, the waypoint names saying which steerpoint each is); its pre-planned threats are zones of their radius named by their code (SA2, AAA ...), on **Mission places**; its lines (up to four of six points) are lines; steerpoints 81 to 99 are markers. Positions are the theatre's: BMS counts feet north and east from the theatre's south-west corner, which the board shows as metres (x east, north up). No Falcon BMS level is in the levels folder yet, so the board shows the cartridge without ground.

**Save as mission…** with **Falcon BMS** writes the board back into the cartridge it came from (or a pilot file picked here): the steerpoints from the flight's route, the threats from the board's zones (a zone's name is written as the threat code, up to three letters), the lines from the lines drawn on the board. Only those entries of the `[STPT]` section change; a steerpoint, threat or line the board left where it was keeps its text, and every other setting of the pilot file (countermeasures, MFDs, radios ...) stays as it was. The file keeps its name, so it can go back into `User\Config`. Without a cartridge to write into, the board makes one holding only `[STPT]`: copy that section into the pilot's own file.

BMS loads the callsign file when the pilot is picked and a TE's cartridge with the TE; loading a campaign mission clears the cartridge's steerpoints, lines and threats, so after it load the cartridge again in the cockpit (the DTE load) or in the planning screen.

Campaign and TE files (`.cam`, `.tac`) are opened as far as their text part goes: the board gets their teams as sides. Their theatre, time, squadrons, flights and units are in compressed binary parts whose layouts change with the BMS version, and are not read; they are not written either.

## From mission to debrief

A line at the top of the board's sidebar says what comes next, with the button that does it: open a mission (or put your units on the board), pick your side and read the briefing, plan, play the round in the game, load the round's replay, compare. **All steps** shows the whole list with what is done ticked.

## What your side sees

A mission opens the way the side you play sees it in the game. On opening, the board asks **Which side do you play?**; then it shows your side's units, routes and tasks, and of the other sides only what your map and briefing show. Hidden units stay out of everything: the board, the lists, the search, the counts, the distances and the route finder. **Save as mission** needs the whole mission, so it asks for the mission maker view.

| Game | What each side sees |
|---|---|
| DCS World | Its own coalition's groups, not the ones set to *Hidden on map* or *Hidden on planner*, nor late-activated groups. Enemy groups only when the mission's forced map option shows all units (or all on the map). Trigger zones are for the mission maker. Map drawings: the common layer for all, each side's layer for that side, the author layer for the mission maker. Each side reads the situation and its own task and briefing pictures, in every language the mission has. |
| War Thunder | Its own team's units; mission areas are for the mission maker. |
| IL-2 Great Battles | Its own coalition's units; map icons for the coalitions they list; each objective for its own coalition; check zones for the mission maker. |
| Arma 3 | Its own side's units; empty vehicles on no side's map; markers on every map except invisible ones; triggers for the mission maker. |
| Arma Reforger | Its own faction's units and spawn points; Scenario Framework areas and triggers for the scenario maker; bases, capture areas and tasks for all. |
| Falcon BMS | A cartridge is one pilot's own data: all of it is shown. |

The panel **Mission and briefing** shows which side you play, the briefing and its pictures, and which of these rules the mission used.

**Mission maker view: shows everything** is for people who build their own missions; it is off by default. In a [session](multiplayer.md#sides-and-fog-of-war) only the host and the member who opened the mission may turn it on, and the member list shows who has it on; the server sends each member only what their side sees. After the round, **Show everything (after the round)** shows the whole mission to everyone, for the debrief.

## Expected contact

Where your briefing or your map says to expect the enemy, the board draws a faint ring with a **?**: a guess, not a known place. Each says where it comes from ("From the briefing: 'Expect an SA-6 at bullseye 090/10'", "From a map marker", "From briefing picture 2", "Added by the team").

They are read from what your side can read: a sentence of the briefing that names a threat (an SA-6, AAA, fighters, armour, artillery, the enemy; in English, German, French, Spanish and Russian) and a place your side can find - a bearing and range from your bullseye, a waypoint of your own flight ("WP 2", "steerpoint 4"), a map reference, an airfield, zone or marker by its name - and markers on your map that name a threat. The ring's size is what the threat reaches. Units hidden from your side are never used.

Map references read, per game:

| Game | Read |
|---|---|
| DCS World | MGRS ("37T GG 12345 67890", or "GG 1234 5678" with the zone of your side's map) and latitude/longitude ("N42°10'30" E041°40'12"", "N42 10.500 E041 40.200", "42.175N 41.67E") |
| Arma 3, Arma Reforger | Grid references of 4 to 10 digits after "grid" or "GR" ("grid 045123", "GR 045 123"): the middle of the square |
| IL-2, War Thunder | Not read: their map squares are the map's own, which the mission file does not carry |

Briefing pictures are not read automatically: open one, then **Put on map** and drag a ring where it shows the enemy.

The team can add, change and remove expected contact in the panel; it is saved with the plan and shared in a session. **Routes on the ground** can keep new and moved ground routes out of expected contact, a little, more or strongly.

## Debrief: plan against what happened

After the round, load its replay (the **Debrief** panel in the **Plan** part of the sidebar has a button for it), then **Compare with the replay**. A mission under fog of war is compared in the after-action view: both sides are shown, so the host (or the mission's opener) shows everything first.

Which replay unit is which plan unit is found by the mission's unit names, then the group with the unit's place in it, then player names, then the same kind of unit nearest to where it started. A name counts whichever side the unit played on: games give out sides anew each match, so a team planned as blue may have played as red, and the names found tell which side was which. **Which unit is which** lists every match and how it was found; pick another unit where it is wrong. The plan's 0:00 is at the round's start; change it if the plan began later.

On the board each unit's real track is drawn next to the plan: the stretches off the planned route orange, a line from where the plan has the unit to where it really is, a red cross where it was lost. The plan's figures are drawn faintly; the solid ones are the real units. The board's time bar plays plan and replay together, and on past the plan's end while the round went on.

The panel says, per step and per unit:

- each waypoint reached on time, early or late (seconds), or never (and how close it came);
- where the unit left its route, how long and how far;
- where it was lost, by whom where the replay says, how far from where the plan had it, and whether contact was expected there;
- per attack, strike or intercept: whether the target died, when and by whom, whether it was where the plan expected it, and how close the attackers came;
- per objective: reached or not, and held or lost at the end;
- per group: whether it kept its shape, and when and by whom it broke up;
- per expected contact: whether the enemy really was there, whether the plan's routes went through it, the losses there; and the losses where no contact was expected.

Each finding is marked as one of three kinds. **Plan did not survive contact**: the unit was lost, the enemy was not where the attack was planned, the target was elsewhere, the timing asked for more than the unit's top speed ([speeds](tactics-speeds.md)), or a ground route had no way through. **Plan not followed**: the unit left its route, was late though it could have made it, never reached a waypoint, broke the formation, or did not come near its target. **Unclear**: the data does not say why (a unit stood still, attackers came close but the target lived). The first finding in time decides a unit's and a step's verdict. Click a time to see that moment on the board.

Which replay, the plan's 0:00 and the matches are saved with the plan and shared in a session; each member needs the same replay loaded to see the comparison. Only the host and members the host lets change the whole plan can change the matches or the 0:00; the others see what they set.

Who destroyed a unit, per replay:

- **OCAP** (Arma 3, Arma Reforger) and **War Thunder** say it: the debrief names the killer.
- **Tacview recordings converted** by `tools/acmi-to-parquet.mjs` carry the shooter of each hit and kill.
- **Tacview recordings opened as they are**: a DCS server's recording has positions only, no launch, hit or kill line. The debrief works it out from the tracks, as Tacview does: a missile's launcher is the unit it names as its parent where the recording has one, else the unit nearest where it appeared; a unit removed within a minute (two for aircraft) of a missile ending within 40 m of it was killed by that missile's launcher. The finding says it was worked out. Where no missile or bomb came near - a gun kill the recorder sampled too coarsely, a crash - it says the replay does not say who.

| Game | Replay the debrief reads | Matched by |
|---|---|---|
| DCS World | Tacview recording (`.acmi`) | Unit name (Tacview's pilot for AI units), group and place in group, player |
| Falcon BMS | Tacview recording (`.acmi`) | Player and group where recorded, else kind and start |
| IL-2 Great Battles | Tacview recording (`.acmi`); IL-2's own `.trk` tracks are not read | Pilot and group where recorded, else kind and start |
| Arma 3, Arma Reforger | OCAP recording | Unit or player name, group |
| War Thunder | `.wrpl` through its converter | Player and vehicle, else kind and start |

## Not yet

- Notes and markers drawn on the board are not written in any game (zones are, in every game). Under fog of war a mission is saved from the mission maker view; a side's view would write only that side's own zones.
- Missions written by the board have not yet been flown in the games by this project; the writers were checked by reading the results back: several hundred DCS, War Thunder and Arma 3 missions, the IL-2 game's own binary missions (turned into text and made binary again by the game's resaver, field for field the same), the shipped Falcon BMS cartridges, and Reforger scenario worlds turned into text (no layer saved by the Workbench was at hand).
- The Reforger game's binary worlds are not read; IL-2's `.msnbin` is read but written as the editor's text.
- Falcon BMS campaigns and TEs are read only for their teams; the cartridge's steerpoint actions (take-off, landing, CAP ...) are kept for steerpoints the cartridge had, and a new steerpoint gets none.
- Debrief: gun kills and crashes in a Tacview recording opened as it is have no killer (see above). Briefing pictures are not read automatically for expected contact.
- War Thunder: of the triggers only the unit orders are read (attack, follow, move, weapons state); spawns, objectives, variables and the conditions other than a unit in an area are not. The positions of a block's second and later figures are the board's guess of the game's formation, and are not written.
